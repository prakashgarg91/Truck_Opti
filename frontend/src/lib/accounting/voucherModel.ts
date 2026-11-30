// Shared voucher model for accounting exports. Pure: no React, no network.
// Every amount is an integer number of paise (1 rupee = 100 paise), so no
// floating point is involved until a value is printed with paiseToPlain.
// A voucher is valid only when its debits and credits add up exactly.

export type VoucherType = 'Payment' | 'Journal' | 'Sales'
export type LedgerSide = 'debit' | 'credit'

export interface LedgerLine {
  ledger: string
  side: LedgerSide
  amountPaise: number
}

export interface Voucher {
  /** Stable source key (expense id, payroll line key). Becomes the voucher number. */
  reference: string
  type: VoucherType
  /** Calendar date, YYYY-MM-DD. */
  date: string
  narration: string
  lines: LedgerLine[]
}

export class AccountingExportError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AccountingExportError'
  }
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

/** True for a real calendar date written as YYYY-MM-DD (rejects 2026-02-30). */
export function isIsoDate(value: string): boolean {
  const m = ISO_DATE.exec(value)
  if (!m) return false
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  const d = new Date(Date.UTC(year, month - 1, day))
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day
}

/** Returns every problem with one voucher. An empty array means the voucher is valid. */
export function voucherProblems(v: Voucher): string[] {
  const problems: string[] = []
  const name = v.reference.trim() || '(no reference)'
  if (v.reference.trim() === '') problems.push('A voucher has no reference.')
  if (!isIsoDate(v.date)) problems.push(`Voucher ${name} has an invalid date "${v.date}".`)
  if (v.lines.length < 2) problems.push(`Voucher ${name} needs at least one debit and one credit line.`)

  let debits = 0
  let credits = 0
  for (const line of v.lines) {
    if (line.ledger.trim() === '') problems.push(`Voucher ${name} has a line without a ledger name.`)
    if (line.side !== 'debit' && line.side !== 'credit') problems.push(`Voucher ${name} has a line with an unknown side.`)
    if (!Number.isSafeInteger(line.amountPaise) || line.amountPaise <= 0) {
      problems.push(`Voucher ${name} has an amount that is not a positive whole number of paise.`)
      continue
    }
    if (line.side === 'debit') debits += line.amountPaise
    else credits += line.amountPaise
  }
  if (!Number.isSafeInteger(debits) || !Number.isSafeInteger(credits)) problems.push(`Voucher ${name} is too large to export.`)
  else if (debits !== credits) problems.push(`Voucher ${name} does not balance: debits ${debits} paise, credits ${credits} paise.`)
  return problems
}

/** Throws AccountingExportError with the first problem, so no unbalanced file is ever built. */
export function validateVouchers(vouchers: Voucher[]): void {
  for (const v of vouchers) {
    const [first] = voucherProblems(v)
    if (first) throw new AccountingExportError(first)
  }
}
