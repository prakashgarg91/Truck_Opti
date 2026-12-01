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

/** Row id and label of the row that holds tyre purchases never fitted inside the range. */
const UNFITTED_ROW_ID = '__unfitted__'
const UNFITTED_LABEL = 'Unfitted'

/**
 * One cost row per truck over [from, to], trucks with no activity included as zero rows, ordered
 * by RC number, plus an 'Unfitted' row when a tyre bought inside the range was never fitted inside it.
 *
 * Fuel comes from fuel logs filled in the range (litres and rupees), plus fuel expense rows of the
 * truck (category 'fuel', paise to rupees) in the range. Those expense rows add money only, never
 * litres, since their litres are unknown. Fuel logs (agency_fuel_logs) carry no reference to an
 * expense row, and expense rows carry no receipt reference, so no safe match exists: Fuel logs and
 * Expenses-fuel are separate entry paths and both are summed, without dedupe.
 * "Other expenses" are the truck's expense rows of every category except fuel, converted from paise
 * to rupees. A tyre's purchase cost is attributed once: to the truck of its first fit event dated in
 * the range (events ordered by date, then creation time), or to the Unfitted row when the tyre was
 * bought inside the range and never fitted inside it. Km run is the spread of the truck's fuel-log
 * odometer readings in the range (0 with fewer than two usable readings).
 */
export function truckCostReport(input: TruckCostReportInput): TruckCostReport {
  const { from, to } = input

  // First fit in range per tyre. Sorting makes the choice independent of the input order.
  const fitEvents = (input.tyreEvents ?? [])
    .filter((e) => e.event === 'fit' && e.truck_id !== null && inRange(e.event_on, from, to))
    .sort(
      (a, b) =>
        a.event_on.localeCompare(b.event_on) || String(a.created_at).localeCompare(String(b.created_at)) || a.id.localeCompare(b.id)
    )
  const firstFitTruck = new Map<string, string>()
  for (const e of fitEvents) {
    if (!firstFitTruck.has(e.tyre_id) && e.truck_id !== null) firstFitTruck.set(e.tyre_id, e.truck_id)
  }

  const tyrePurchaseByTruck = new Map<string, number>()
  let unfittedPurchaseCost = 0
  let unfittedTyres = 0
  const seenTyres = new Set<string>()
  for (const tyre of input.tyres ?? []) {
    if (seenTyres.has(tyre.id)) continue
    seenTyres.add(tyre.id)
    const cost = num(tyre.cost)
    const truckId = firstFitTruck.get(tyre.id)
    if (truckId !== undefined) {
      tyrePurchaseByTruck.set(truckId, (tyrePurchaseByTruck.get(truckId) ?? 0) + cost)
    } else if (inRange(tyre.purchase_date, from, to)) {
      unfittedPurchaseCost += cost
      unfittedTyres += 1
    }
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
    let fuelExpensePaise = 0
    for (const expense of input.expenses ?? []) {
      if (expense.truck_id !== truck.id || !inRange(expense.spent_on, from, to)) continue
      if (expense.category === 'fuel') fuelExpensePaise += num(expense.amount_paise)
      else otherPaise += num(expense.amount_paise)
    }

    const tyrePurchaseCost = tyrePurchaseByTruck.get(truck.id) ?? 0

    const kmRun = minKm !== null && maxKm !== null ? round2(maxKm - minKm) : 0
    const row: TruckCostReportRow = {
      truckId: truck.id,
      rcNumber: truck.rc_number,
      litres: round2(litres),
      fuelCost: round2(fuelCost + fuelExpensePaise / 100),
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

  if (unfittedTyres > 0) {
    rows.push({
      truckId: UNFITTED_ROW_ID,
      rcNumber: UNFITTED_LABEL,
      litres: 0,
      fuelCost: 0,
      otherExpensesCost: 0,
      tyrePurchaseCost: round2(unfittedPurchaseCost),
      totalCost: round2(unfittedPurchaseCost),
      kmRun: 0,
      costPerKm: null,
    })
  }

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
  'Fuel cost (logs + expense entries) (INR)',
  'Other expenses (INR)',
  'Tyre purchases (attributed to first truck fitted) (INR)',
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
