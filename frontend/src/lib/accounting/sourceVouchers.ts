// Turns the rows the agency pages already show into balanced vouchers.
// Pure: the caller passes plain values, so the pages keep their own loading.

import { DEFAULT_LEDGER_NAMES, expenseLedgerName, type LedgerNames } from './ledgers'
import type { LedgerLine, Voucher } from './voucherModel'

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
