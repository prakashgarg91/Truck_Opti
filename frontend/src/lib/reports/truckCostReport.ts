// Pure per-truck cost report: no React, no network, no clock reads.
// Fuel log and tyre purchase money is INR rupees (numeric(12,2) in the database); expense rows
// arrive in paise and are converted here. Dates are ISO calendar days (YYYY-MM-DD) compared as
// plain strings, so both ends of the range are inclusive.

import type { FuelLogRow, TruckRow, TyreEventRow, TyreRow } from '../../services/agencyFleetCareApi'
import type { ExpenseRow } from '../../services/agencyExpensesApi'
import { csvDocument } from '../accounting/csvSafe'

export interface TruckCostReportInput {
  from: string
  to: string
  trucks?: readonly TruckRow[]
  fuelLogs?: readonly FuelLogRow[]
  tyres?: readonly TyreRow[]
  tyreEvents?: readonly TyreEventRow[]
  expenses?: readonly ExpenseRow[]
}

export interface TruckCostTotals {
  litres: number
  fuelCost: number
  otherExpensesCost: number
  tyrePurchaseCost: number
  totalCost: number
  kmRun: number
  /** Null when no distance was run, so a cost per km cannot exist. */
  costPerKm: number | null
}

export interface TruckCostReportRow extends TruckCostTotals {
  truckId: string
  rcNumber: string
}

export interface TruckCostReport {
  from: string
  to: string
  rows: TruckCostReportRow[]
  totals: TruckCostTotals
}

const round2 = (n: number): number => Math.round(n * 100) / 100
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const num = (v: unknown): number => (finite(v) ? v : 0)

/** Inclusive ISO-day range check. A missing or malformed day simply never matches. */
const inRange = (day: unknown, from: string, to: string): boolean => typeof day === 'string' && day >= from && day <= to

/**
 * One cost row per truck over [from, to], trucks with no activity included as zero rows, ordered
 * by RC number.
 *
 * Fuel comes from fuel logs filled in the range (litres and rupees). "Other expenses" are the
 * truck's expense rows of every category except fuel, converted from paise to rupees; fuel is
 * skipped there so it is never counted twice. A tyre's purchase cost lands on every truck it was
 * fitted on with a fit event dated inside the range, once per truck. Km run is the spread of the
 * truck's fuel-log odometer readings in the range (0 with fewer than two usable readings).
 */
export function truckCostReport(input: TruckCostReportInput): TruckCostReport {
  const { from, to } = input

  const tyreCostById = new Map<string, number>()
  for (const tyre of input.tyres ?? []) tyreCostById.set(tyre.id, num(tyre.cost))

  const fittedTyres = new Map<string, Set<string>>()
  for (const e of input.tyreEvents ?? []) {
    if (e.event !== 'fit' || e.truck_id === null || !inRange(e.event_on, from, to)) continue
    const set = fittedTyres.get(e.truck_id) ?? new Set<string>()
    set.add(e.tyre_id)
    fittedTyres.set(e.truck_id, set)
  }

  const rows: TruckCostReportRow[] = []
  const seenTrucks = new Set<string>()
  for (const truck of input.trucks ?? []) {
    if (seenTrucks.has(truck.id)) continue
    seenTrucks.add(truck.id)

    let litres = 0
    let fuelCost = 0
    let minKm: number | null = null
    let maxKm: number | null = null
    for (const log of input.fuelLogs ?? []) {
      if (log.truck_id !== truck.id || !inRange(log.filled_on, from, to)) continue
      litres += num(log.litres)
      fuelCost += num(log.total_amount)
      if (finite(log.odometer_km)) {
        minKm = minKm === null ? log.odometer_km : Math.min(minKm, log.odometer_km)
        maxKm = maxKm === null ? log.odometer_km : Math.max(maxKm, log.odometer_km)
      }
    }

    let otherPaise = 0
    for (const expense of input.expenses ?? []) {
      if (expense.truck_id !== truck.id || !inRange(expense.spent_on, from, to) || expense.category === 'fuel') continue
      otherPaise += num(expense.amount_paise)
    }

    let tyrePurchaseCost = 0
    for (const tyreId of fittedTyres.get(truck.id) ?? []) tyrePurchaseCost += tyreCostById.get(tyreId) ?? 0

    const kmRun = minKm !== null && maxKm !== null ? round2(maxKm - minKm) : 0
    const row: TruckCostReportRow = {
      truckId: truck.id,
      rcNumber: truck.rc_number,
      litres: round2(litres),
      fuelCost: round2(fuelCost),
      otherExpensesCost: round2(otherPaise / 100),
      tyrePurchaseCost: round2(tyrePurchaseCost),
      totalCost: 0,
      kmRun,
      costPerKm: null,
    }
    row.totalCost = round2(row.fuelCost + row.otherExpensesCost + row.tyrePurchaseCost)
    row.costPerKm = kmRun > 0 ? round2(row.totalCost / kmRun) : null
    rows.push(row)
  }
  rows.sort((a, b) => a.rcNumber.localeCompare(b.rcNumber) || a.truckId.localeCompare(b.truckId))

  const sum = (pick: (r: TruckCostReportRow) => number): number => rows.reduce((acc, r) => acc + pick(r), 0)
  const totals: TruckCostTotals = {
    litres: round2(sum((r) => r.litres)),
    fuelCost: round2(sum((r) => r.fuelCost)),
    otherExpensesCost: round2(sum((r) => r.otherExpensesCost)),
    tyrePurchaseCost: round2(sum((r) => r.tyrePurchaseCost)),
    totalCost: round2(sum((r) => r.totalCost)),
    kmRun: round2(sum((r) => r.kmRun)),
    costPerKm: null,
  }
  totals.costPerKm = totals.kmRun > 0 ? round2(totals.totalCost / totals.kmRun) : null

  return { from, to, rows, totals }
}

const CSV_HEADER = [
  'Truck',
  'Litres',
  'Fuel cost (INR)',
  'Other expenses (INR)',
  'Tyre purchases (INR)',
  'Total cost (INR)',
  'Km run',
  'Cost per km (INR)',
]

const money = (n: number): string => n.toFixed(2)
const km = (n: number): string => String(round2(n))
const perKm = (n: number | null): string => (n === null ? '' : n.toFixed(2))

const csvRow = (label: string, t: TruckCostTotals): (string | number)[] => [
  label,
  t.litres.toFixed(2),
  money(t.fuelCost),
  money(t.otherExpensesCost),
  money(t.tyrePurchaseCost),
  money(t.totalCost),
  km(t.kmRun),
  perKm(t.costPerKm),
]

/** CSV text for the report: a header, one line per truck and a TOTAL line, formula-safe cells. */
export function truckCostReportCsv(report: TruckCostReport): string {
  const rows = report.rows.map((r) => csvRow(r.rcNumber, r))
  rows.push(csvRow('TOTAL', report.totals))
  return csvDocument(CSV_HEADER, rows)
}
