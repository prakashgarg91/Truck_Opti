// Pure expense summary report for a date range: no React, no network, no clock reads.
// Expense rows arrive in integer paise; fuel-log money is INR rupees (numeric(12,2) in the
// database) and is converted to paise here, so every total is an exact integer with no float
// drift. Fuel filled on the Fuel page is not an expense row: it is reported as its own
// 'fuel_log' category next to the canonical expense categories. Dates are ISO calendar days
// (YYYY-MM-DD) compared as plain strings, so both ends of the range are inclusive.

import { EXPENSE_CATEGORIES } from '../../services/agencyExpensesApi'
import type { ExpenseRow, TruckRow } from '../../services/agencyExpensesApi'
import type { FuelLogRow } from '../../services/agencyFleetCareApi'
import { csvDocument, paiseToPlain } from '../accounting/csvSafe'

export interface ExpenseSummaryReportInput {
  from: string
  to: string
  trucks?: readonly TruckRow[]
  expenses?: readonly ExpenseRow[]
  fuelLogs?: readonly FuelLogRow[]
}

export interface ExpenseSummaryCategoryRow {
  category: string
  /** One integer-paise cell per month column, in the same order as `months`. */
  cells: number[]
  /** Row total in integer paise. */
  totalPaise: number
}

export interface ExpenseSummaryTopTruck {
  truckId: string
  /** RC number when the roster knows the truck, else the raw id. */
  rcNumber: string
  totalPaise: number
}

export interface ExpenseSummaryReport {
  from: string
  to: string
  /** Ordered month columns (YYYY-MM): the months the range spans, plus any data-only month. */
  months: string[]
  /** One row per report category: the seven canonical expense categories, then 'fuel_log'. */
  rows: ExpenseSummaryCategoryRow[]
  /** Column totals in integer paise, in the same order as `months`. */
  monthTotals: number[]
  /** Grand total over every category and month, in integer paise. */
  totalPaise: number
  /** Up to five trucks with expense in the range, highest total first. */
  topTrucks: ExpenseSummaryTopTruck[]
}

interface Contribution {
  month: string
  category: string
  paise: number
  truckId: string | null
}

const FUEL_LOG_CATEGORY = 'fuel_log'
const REPORT_CATEGORIES: readonly string[] = [...EXPENSE_CATEGORIES, FUEL_LOG_CATEGORY]
const CANONICAL_CATEGORIES: ReadonlySet<string> = new Set<string>(EXPENSE_CATEGORIES)

/** A range spanning more months than this falls back to the months actually seen in the data. */
const MAX_RANGE_MONTHS = 24

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const num = (v: unknown): number => (finite(v) ? v : 0)
/** Malformed fractional paise are truncated so the integer-paise invariant always holds. */
const toPaise = (v: unknown): number => Math.trunc(num(v))
/** Fuel-log rupees -> integer paise. */
const rupeesToPaise = (rupees: unknown): number => (finite(rupees) ? Math.round(rupees * 100) : 0)

/** Inclusive ISO-day range check. A missing or malformed day simply never matches. */
const inRange = (day: unknown, from: string, to: string): boolean => typeof day === 'string' && day >= from && day <= to

const monthKey = (day: string): string | null => {
  const m = /^(\d{4}-\d{2})/.exec(day)
  return m === null ? null : m[1]
}

const monthIndex = (key: string): number => Number(key.slice(0, 4)) * 12 + (Number(key.slice(5, 7)) - 1)

const monthKeyOfIndex = (index: number): string =>
  `${String(Math.floor(index / 12)).padStart(4, '0')}-${String((index % 12) + 1).padStart(2, '0')}`

/** The months the range spans, ascending; null when the days are malformed or the span is absurd. */
function rangeMonths(from: string, to: string): string[] | null {
  const first = monthKey(from)
  const last = monthKey(to)
  if (first === null || last === null) return null
  const start = monthIndex(first)
  const end = monthIndex(last)
  if (end < start || end - start + 1 > MAX_RANGE_MONTHS) return null
  const months: string[] = []
  for (let i = start; i <= end; i++) months.push(monthKeyOfIndex(i))
  return months
}

/** Union of two ascending month lists, ascending, duplicates dropped (YYYY-MM sorts chronologically). */
const mergeMonths = (a: readonly string[], b: readonly string[]): string[] => [...new Set([...a, ...b])].sort()

/**
 * Totals by category and by month over [from, to], in exact integer paise.
 *
 * Every expense row in range lands in its canonical category (a category outside the expected
 * list is grouped as 'other'); every fuel log in range lands in the extra 'fuel_log' category,
 * so fuel entered on the Fuel page is included next to expense-category fuel, never merged with
 * it. The matrix months are the months the range spans — empty months stay visible — plus any
 * month seen only in the data when the range itself cannot be parsed. Rows without a usable day
 * are skipped; the function never throws on empty or malformed input. Truck totals cover
 * expenses and fuel logs that carry a truck id; the top five are ordered by total descending,
 * ties broken by RC number (raw id for a truck missing from the roster).
 */
export function expenseSummaryReport(input: ExpenseSummaryReportInput | null | undefined): ExpenseSummaryReport {
  const from = typeof input?.from === 'string' ? input.from : ''
  const to = typeof input?.to === 'string' ? input.to : ''

  const rcById = new Map<string, string>()
  for (const truck of input?.trucks ?? []) {
    if (!truck || typeof truck.id !== 'string') continue
    if (!rcById.has(truck.id)) rcById.set(truck.id, typeof truck.rc_number === 'string' ? truck.rc_number : truck.id)
  }

  const rowIndexByCategory = new Map<string, number>(REPORT_CATEGORIES.map((category, i) => [category, i]))
  const categoryOf = (category: unknown): string =>
    typeof category === 'string' && CANONICAL_CATEGORIES.has(category) ? category : 'other'

  const contributions: Contribution[] = []
  for (const expense of input?.expenses ?? []) {
    if (!expense || !inRange(expense.spent_on, from, to)) continue
    const month = monthKey(expense.spent_on)
    if (month === null) continue
    contributions.push({
      month,
      category: categoryOf(expense.category),
      paise: toPaise(expense.amount_paise),
      truckId: typeof expense.truck_id === 'string' ? expense.truck_id : null,
    })
  }
  for (const log of input?.fuelLogs ?? []) {
    if (!log || !inRange(log.filled_on, from, to)) continue
    const month = monthKey(log.filled_on)
    if (month === null) continue
    contributions.push({
      month,
      category: FUEL_LOG_CATEGORY,
      paise: rupeesToPaise(log.total_amount),
      truckId: typeof log.truck_id === 'string' ? log.truck_id : null,
    })
  }

  const months = mergeMonths(rangeMonths(from, to) ?? [], [...new Set(contributions.map((c) => c.month))])
  const colIndexByMonth = new Map(months.map((month, i) => [month, i]))

  const rows: ExpenseSummaryCategoryRow[] = REPORT_CATEGORIES.map((category) => ({
    category,
    cells: months.map(() => 0),
    totalPaise: 0,
  }))
  const truckTotals = new Map<string, number>()
  for (const c of contributions) {
    const row = rowIndexByCategory.get(c.category)
    const col = colIndexByMonth.get(c.month)
    if (row === undefined || col === undefined) continue
    rows[row].cells[col] += c.paise
    rows[row].totalPaise += c.paise
    if (c.truckId !== null) truckTotals.set(c.truckId, (truckTotals.get(c.truckId) ?? 0) + c.paise)
  }

  const monthTotals = months.map((_, i) => rows.reduce((acc, r) => acc + r.cells[i], 0))
  const totalPaise = monthTotals.reduce((acc, v) => acc + v, 0)

  const topTrucks: ExpenseSummaryTopTruck[] = [...truckTotals.entries()]
    .filter(([, paise]) => paise > 0)
    .map(([truckId, paise]) => ({ truckId, rcNumber: rcById.get(truckId) ?? truckId, totalPaise: paise }))
    .sort((a, b) => b.totalPaise - a.totalPaise || a.rcNumber.localeCompare(b.rcNumber) || a.truckId.localeCompare(b.truckId))
    .slice(0, 5)

  return { from, to, months, rows, monthTotals, totalPaise, topTrucks }
}

const CSV_TOP_HEADER = ['Truck', 'Total expense (INR)']

/**
 * CSV text for the report: the category-by-month matrix with row and column totals, a blank
 * line, then the top-truck section. Money cells are plain rupees via paiseToPlain and text
 * cells are formula-guarded by csvDocument (csvSafe).
 */
export function expenseSummaryCsv(report: ExpenseSummaryReport): string {
  const header = ['Category', ...report.months, 'Total (INR)']
  const body: (string | number)[][] = report.rows.map((r) => [
    r.category,
    ...r.cells.map(paiseToPlain),
    paiseToPlain(r.totalPaise),
  ])
  body.push(['TOTAL', ...report.monthTotals.map(paiseToPlain), paiseToPlain(report.totalPaise)])
  const top = report.topTrucks.map((t) => [t.rcNumber, paiseToPlain(t.totalPaise)] as (string | number)[])
  return csvDocument(header, body) + '\r\n' + csvDocument(CSV_TOP_HEADER, top)
}
