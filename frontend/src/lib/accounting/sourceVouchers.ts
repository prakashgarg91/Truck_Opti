// Turns the rows the agency pages already show into balanced vouchers.
// Pure: the caller passes plain values, so the pages keep their own loading.

import { DEFAULT_LEDGER_NAMES, expenseLedgerName, type LedgerNames } from './ledgers'
import { AccountingExportError, type LedgerLine, type Voucher } from './voucherModel'

export interface ExpenseSource {
  id: string
  category: string
  amountPaise: number
  spentOn: string
  truckLabel: string
  note: string | null
}

/** One Payment voucher per expense: Dr expense ledger, Cr payment account. */
export function expenseVouchers(expenses: ExpenseSource[], names: LedgerNames = DEFAULT_LEDGER_NAMES): Voucher[] {
  return expenses.map((e) => {
    const detail = [e.truckLabel, e.note?.trim()].filter((part): part is string => !!part && part.length > 0)
    const lines: LedgerLine[] = [
      { ledger: expenseLedgerName(names, e.category), side: 'debit', amountPaise: e.amountPaise },
      { ledger: names.paymentAccount, side: 'credit', amountPaise: e.amountPaise },
    ]
    return {
      reference: `expense-${e.id}`,
      type: 'Payment',
      date: e.spentOn,
      narration: [expenseLedgerName(names, e.category), ...detail].join(' - '),
      lines,
    }
  })
}

export interface PayrollLineSource {
  /** Driver id: unique within the period, so it makes the voucher reference stable. */
  driverId: string
  driverLabel: string
  basePaise: number
  tripsPaise: number
  advancesPaise: number
  deductionsPaise: number
  carriedInPaise: number
  netPaise: number
  shortfallPaise: number
}

/**
 * One Journal voucher per driver for a closed period, dated the period end.
 * Earnings (base + trips) are expensed. Recoveries (advances, deductions and the
 * carried-in shortfall) and the net payable clear against them. A new shortfall
 * is a receivable. The server guarantees net - shortfall = earnings - owed, so
 * the voucher balances; validateVouchers still checks it before any export.
 */
export function payrollVouchers(
  period: { start: string; end: string },
  lines: PayrollLineSource[],
  names: LedgerNames = DEFAULT_LEDGER_NAMES
): Voucher[] {
  const out: Voucher[] = []
  for (const l of lines) {
    const earnings = l.basePaise + l.tripsPaise
    const candidates: LedgerLine[] = [
      { ledger: names.driverSalary, side: 'debit', amountPaise: earnings },
      { ledger: names.driverShortfall, side: 'debit', amountPaise: l.shortfallPaise },
      { ledger: names.driverAdvances, side: 'credit', amountPaise: l.advancesPaise },
      { ledger: names.driverDeductions, side: 'credit', amountPaise: l.deductionsPaise },
      { ledger: names.driverShortfall, side: 'credit', amountPaise: l.carriedInPaise },
      { ledger: names.driverPayable, side: 'credit', amountPaise: l.netPaise },
    ]
    const entries = candidates.filter((c) => c.amountPaise !== 0)
    if (entries.length === 0) continue
    out.push({
      reference: `payroll-${period.start}-${period.end}-${l.driverId}`,
      type: 'Journal',
      date: period.end,
      narration: `Driver pay ${period.start} to ${period.end}: ${l.driverLabel}`,
      lines: entries,
    })
  }
  return out
}

export type InvoiceSourceStatus = 'draft' | 'issued' | 'partly_paid' | 'paid' | 'cancelled'

export interface InvoiceSource {
  id: string
  invoiceNumber: string
  /** Issue date, YYYY-MM-DD. */
  issuedOn: string
  clientName: string
  status: InvoiceSourceStatus
  subtotalPaise: number
  cgstPaise: number
  sgstPaise: number
  igstPaise: number
  /** Signed: the server rounds the total to the whole rupee, so this can be negative. */
  roundOffPaise: number
  totalPaise: number
}

export interface InvoiceSkipCounts {
  cancelled: number
  draft: number
  /** Total is zero: nothing to book. */
  zeroValue: number
}

function isExportable(inv: InvoiceSource): boolean {
  return inv.status === 'issued' || inv.status === 'partly_paid' || inv.status === 'paid'
}

/** Counts the invoices invoiceVouchers leaves out, for the note shown next to the export. */
export function countSkippedInvoices(invoices: InvoiceSource[]): InvoiceSkipCounts {
  const counts: InvoiceSkipCounts = { cancelled: 0, draft: 0, zeroValue: 0 }
  for (const inv of invoices) {
    if (inv.status === 'cancelled') counts.cancelled++
    else if (inv.status === 'draft') counts.draft++
    else if (isExportable(inv) && inv.totalPaise === 0) counts.zeroValue++
  }
  return counts
}

/**
 * One Sales voucher per exportable invoice: Dr client for the total, Cr freight
 * income for the taxable value, Cr output CGST/SGST/IGST when present, and the
 * round-off on whichever side it falls. Zero-tax (unregistered) invoices simply
 * have no tax lines. Cancelled and draft invoices are skipped (see countSkippedInvoices).
 * Throws AccountingExportError if an invoice's parts do not add up to its total.
 */
export function invoiceVouchers(invoices: InvoiceSource[], names: LedgerNames = DEFAULT_LEDGER_NAMES): Voucher[] {
  const out: Voucher[] = []
  for (const inv of invoices) {
    if (!isExportable(inv) || inv.totalPaise === 0) continue
    const parts = [inv.subtotalPaise, inv.cgstPaise, inv.sgstPaise, inv.igstPaise, inv.roundOffPaise]
    const reconciled = parts.reduce((sum, p) => sum + p, 0)
    if (!Number.isSafeInteger(reconciled) || reconciled !== inv.totalPaise) {
      throw new AccountingExportError(`Invoice ${inv.invoiceNumber} parts do not add up to its total. Nothing was exported.`)
    }
    const client = inv.clientName.trim() || 'Unnamed client'
    const credits: LedgerLine[] = [
      { ledger: names.salesIncome, side: 'credit', amountPaise: inv.subtotalPaise },
      { ledger: names.outputCgst, side: 'credit', amountPaise: inv.cgstPaise },
      { ledger: names.outputSgst, side: 'credit', amountPaise: inv.sgstPaise },
      { ledger: names.outputIgst, side: 'credit', amountPaise: inv.igstPaise },
    ]
    if (inv.roundOffPaise > 0) credits.push({ ledger: names.roundOff, side: 'credit', amountPaise: inv.roundOffPaise })
    if (inv.roundOffPaise < 0) credits.push({ ledger: names.roundOff, side: 'debit', amountPaise: -inv.roundOffPaise })
    const lines: LedgerLine[] = [
      { ledger: client, side: 'debit', amountPaise: inv.totalPaise },
      ...credits.filter((c) => c.amountPaise !== 0),
    ]
    out.push({
      reference: `invoice-${inv.id}`,
      type: 'Sales',
      date: inv.issuedOn,
      narration: `Freight invoice ${inv.invoiceNumber} - ${client}`,
      lines,
    })
  }
  return out
}
