// Truck profitability report (issue #71): pure presentation helpers. No React, no network, no clock.
//
// Every money figure here comes from the database function agency_truck_profitability
// (20261208020000_truck_profitability.sql). That function owns the formula: revenue attribution, the
// direct-cost sums and the margin. This module only shapes the returned figures for display and CSV:
// the percentage and the per-km figure are derived presentation values, and the warnings are counts
// the database already computed.

import { formatPaise } from '../rupees'
import { csvCell, paiseToPlain } from '../payrollCsv'

export const TRUCK_COST_KEYS = [
  'fuel',
  'toll',
  'maintenance',
  'driverAllowance',
  'insurance',
  'permit',
  'other',
  'tyre',
  'driverTripPay',
  'hiredVendor',
] as const
export type TruckCostKey = (typeof TRUCK_COST_KEYS)[number]

export const TRUCK_COST_LABEL: Record<TruckCostKey, string> = {
  fuel: 'Fuel',
  toll: 'Toll',
  maintenance: 'Maintenance',
  driverAllowance: 'Driver allowance',
  insurance: 'Insurance',
  permit: 'Permit',
  other: 'Other',
  tyre: 'Tyres',
  driverTripPay: 'Driver trip pay',
  hiredVendor: 'Hired vendor',
}

export interface ProfitabilityTruck {
  truckId: string
  rcNumber: string
  vehicleType: string
  revenuePaise: number
  invoiceCount: number
  directCostPaise: number
  marginPaise: number
  costs: Record<TruckCostKey, number>
  /** Null when no delivered distance exists for the truck in the range. */
  distanceKm: number | null
  tripJobCount: number
  fuelLogRows: number
  fuelOverlap: boolean
}

export interface ProfitabilityGaps {
  invoicesUnattributed: number
  invoicesUnattributedPaise: number
  expensesWithoutTruck: number
  vendorBillsWithoutJob: number
  vendorBillsJobWithoutTruck: number
  openPayrollPeriods: number
  tyreCostNotRecorded: number
  fuelOverlapTrucks: number
  invoicesUncollected: number
  uncollectedPaise: number
}

export interface ProfitabilityReport {
  from: string
  to: string
  trucks: ProfitabilityTruck[]
  unattributed: { revenuePaise: number; invoiceCount: number }
  agencyLevel: {
    expenseByCategory: Record<string, number>
    expensesPaise: number
    basePayPaise: number
    driverTripPayUnassignedPaise: number
    hiredVendorUnassignedPaise: number
    totalPaise: number
  }
  totals: {
    truckRevenuePaise: number
    unattributedRevenuePaise: number
    revenuePaise: number
    directCostPaise: number
    truckMarginPaise: number
    agencyLevelCostPaise: number
    netMarginPaise: number
    distanceKm: number
    cashCollectedPaise: number
  }
  gaps: ProfitabilityGaps
}

export type SortKey = 'rc' | 'revenue' | 'directCost' | 'margin' | 'marginPct' | 'perKm'
export type SortDir = 'asc' | 'desc'

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const num = (v: unknown): number => (isFiniteNumber(v) ? v : 0)

/**
 * Margin as a percentage of revenue, one decimal place. Null when there is no revenue, because a
 * percentage of zero revenue is undefined (an idle truck with costs must not read as 0%).
 */
export function marginPercent(marginPaise: number, revenuePaise: number): number | null {
  if (!isFiniteNumber(marginPaise) || !isFiniteNumber(revenuePaise) || revenuePaise <= 0) return null
  return Math.round((marginPaise / revenuePaise) * 1000) / 10
}

/** Margin per km in paise (rounded), or null when no distance was run. */
export function marginPerKmPaise(marginPaise: number, distanceKm: number | null): number | null {
  if (!isFiniteNumber(marginPaise) || distanceKm === null || !isFiniteNumber(distanceKm) || distanceKm <= 0) return null
  return Math.round(marginPaise / distanceKm)
}

/** Display text for a percentage: "12.3%", or an em dash when undefined. */
export function formatPercent(value: number | null): string {
  return value === null ? '—' : `${value.toFixed(1)}%`
}

/** Display text for a km figure, or an em dash when no distance exists. */
export function formatKm(value: number | null): string {
  if (value === null || !isFiniteNumber(value)) return '—'
  return `${value.toLocaleString('en-IN', { maximumFractionDigits: 1 })} km`
}

/** Display text for money, with the rupee sign; a null amount reads as an em dash. */
export function formatMoney(paise: number | null): string {
  return paise === null || !isFiniteNumber(paise) ? '—' : formatPaise(paise)
}

/** Display text for a per-km figure in rupees, or an em dash. */
export function formatPerKm(paisePerKm: number | null): string {
  return paisePerKm === null ? '—' : `${formatPaise(paisePerKm)} / km`
}

/**
 * Sorted copy of the truck rows. Ties fall back to the RC number so the order is stable. Rows with
 * no value for the key (no distance for per km, no revenue for margin percent) always sort last.
 */
export function sortTrucks(trucks: readonly ProfitabilityTruck[], key: SortKey, dir: SortDir): ProfitabilityTruck[] {
  const value = (t: ProfitabilityTruck): number | string | null => {
    switch (key) {
      case 'rc':
        return t.rcNumber
      case 'revenue':
        return num(t.revenuePaise)
      case 'directCost':
        return num(t.directCostPaise)
      case 'margin':
        return num(t.marginPaise)
      case 'marginPct':
        return marginPercent(t.marginPaise, t.revenuePaise)
      case 'perKm':
        return marginPerKmPaise(t.marginPaise, t.distanceKm)
    }
  }
  const sign = dir === 'asc' ? 1 : -1
  return [...trucks].sort((a, b) => {
    const va = value(a)
    const vb = value(b)
    if (va === null && vb === null) return a.rcNumber.localeCompare(b.rcNumber)
    if (va === null) return 1
    if (vb === null) return -1
    let cmp: number
    if (typeof va === 'string' || typeof vb === 'string') cmp = String(va).localeCompare(String(vb))
    else cmp = (va as number) - (vb as number)
    if (cmp === 0) return a.rcNumber.localeCompare(b.rcNumber)
    return cmp * sign
  })
}

export interface ProfitabilityWarning {
  key: keyof ProfitabilityGaps
  count: number
  message: string
}

/**
 * The page warnings, one per gap with a non-zero count, in the order the page shows them. Counts come
 * from the database; the message wording is the only thing decided here.
 */
export function profitabilityWarnings(gaps: ProfitabilityGaps): ProfitabilityWarning[] {
  const out: ProfitabilityWarning[] = []
  const add = (key: keyof ProfitabilityGaps, count: number, message: (n: number) => string) => {
    const n = num(count)
    if (n > 0) out.push({ key, count: n, message: message(n) })
  }
  add('invoicesUnattributed', gaps.invoicesUnattributed, (n) => `${n} invoice${n === 1 ? '' : 's'} not linked to a consignment with a truck job. Shown under Unattributed.`)
  add('expensesWithoutTruck', gaps.expensesWithoutTruck, (n) => `${n} expense${n === 1 ? '' : 's'} with no truck. Counted at agency level.`)
  add('vendorBillsWithoutJob', gaps.vendorBillsWithoutJob, (n) => `${n} vendor bill${n === 1 ? '' : 's'} with no job. Counted at agency level.`)
  add('vendorBillsJobWithoutTruck', gaps.vendorBillsJobWithoutTruck, (n) => `${n} vendor bill${n === 1 ? '' : 's'} on a job with no truck. Counted at agency level.`)
  add('openPayrollPeriods', gaps.openPayrollPeriods, (n) => `${n} payroll period${n === 1 ? ' is' : 's are'} still open in this range. Their pay is not counted until closed.`)
  add('tyreCostNotRecorded', gaps.tyreCostNotRecorded, (n) => `Tyre cost not recorded for ${n} tyre${n === 1 ? '' : 's'}.`)
  add('fuelOverlapTrucks', gaps.fuelOverlapTrucks, (n) => `${n} truck${n === 1 ? ' has' : 's have'} both fuel logs and fuel expenses. Cost uses fuel expenses only.`)
  add('invoicesUncollected', gaps.invoicesUncollected, (n) => `Revenue is invoiced, not collected: ${n} invoice${n === 1 ? '' : 's'} with ${formatPaise(num(gaps.uncollectedPaise))} outstanding.`)
  return out
}

const CSV_HEADER = [
  'Truck',
  'Vehicle type',
  'Revenue (INR)',
  'Fuel (INR)',
  'Toll (INR)',
  'Maintenance (INR)',
  'Driver allowance (INR)',
  'Insurance (INR)',
  'Permit (INR)',
  'Other (INR)',
  'Tyres (INR)',
  'Driver trip pay (INR)',
  'Hired vendor (INR)',
  'Direct cost (INR)',
  'Margin (INR)',
  'Margin %',
  'Distance (km)',
  'Margin per km (INR)',
]

/** Rupee text for a spreadsheet: plain digits with an optional minus, read as a number (never a formula). */
const rupeeCell = (paise: number): string => paiseToPlain(num(paise))

/** Plain numeric text (for example "-1967.67" or "12.3"): written raw so a minus sign is not quote-prefixed. */
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/

/** One cell: numbers and plain numeric text go out raw; any other text goes through the formula guard. */
function cell(value: string | number | null): string {
  if (value === null) return ''
  if (typeof value === 'number') return String(value)
  if (PLAIN_NUMBER.test(value)) return value
  return csvCell(value)
}

function csvLine(cells: (string | number | null)[]): string {
  return cells.map(cell).join(',')
}

/**
 * CSV for the report: one row per truck (sorted by RC number), then the Unattributed revenue row,
 * the agency-level costs row, a totals row and the net margin row. CRLF line endings, one header row,
 * trailing newline.
 */
export function truckProfitabilityCsv(report: ProfitabilityReport): string {
  const trucks = sortTrucks(report.trucks, 'rc', 'asc')
  const lines: string[] = [csvLine(CSV_HEADER)]
  for (const t of trucks) {
    const pct = marginPercent(t.marginPaise, t.revenuePaise)
    const perKm = marginPerKmPaise(t.marginPaise, t.distanceKm)
    lines.push(
      csvLine([
        t.rcNumber,
        t.vehicleType,
        rupeeCell(t.revenuePaise),
        rupeeCell(t.costs.fuel),
        rupeeCell(t.costs.toll),
        rupeeCell(t.costs.maintenance),
        rupeeCell(t.costs.driverAllowance),
        rupeeCell(t.costs.insurance),
        rupeeCell(t.costs.permit),
        rupeeCell(t.costs.other),
        rupeeCell(t.costs.tyre),
        rupeeCell(t.costs.driverTripPay),
        rupeeCell(t.costs.hiredVendor),
        rupeeCell(t.directCostPaise),
        rupeeCell(t.marginPaise),
        pct === null ? null : pct.toFixed(1),
        t.distanceKm === null ? null : t.distanceKm,
        perKm === null ? null : rupeeCell(perKm),
      ]),
    )
  }
  const unattributed = report.unattributed.revenuePaise
  lines.push(
    csvLine(['Unattributed (revenue not linked to a truck)', '', rupeeCell(unattributed), '', '', '', '', '', '', '', '', '', '', '', rupeeCell(unattributed), '', '', '']),
  )
  lines.push(
    csvLine(['Agency level costs (not allocated to trucks)', '', '', '', '', '', '', '', '', '', '', '', '', '', rupeeCell(-report.agencyLevel.totalPaise), '', '', '']),
  )
  const totals = report.totals
  const totalPct = marginPercent(totals.truckMarginPaise, totals.truckRevenuePaise)
  lines.push(
    csvLine([
      'TOTAL trucks',
      '',
      rupeeCell(totals.truckRevenuePaise),
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      rupeeCell(totals.directCostPaise),
      rupeeCell(totals.truckMarginPaise),
      totalPct === null ? null : totalPct.toFixed(1),
      totals.distanceKm > 0 ? totals.distanceKm : null,
      '',
    ]),
  )
  lines.push(
    csvLine(['NET MARGIN (after unattributed revenue and agency level costs)', '', '', '', '', '', '', '', '', '', '', '', '', '', rupeeCell(totals.netMarginPaise), '', '', '']),
  )
  return lines.join('\r\n') + '\r\n'
}
