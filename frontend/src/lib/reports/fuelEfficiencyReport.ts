// Pure fuel efficiency report for a chosen date range: no React, no network, no clock reads.
// The caller passes fuel logs already filtered to the range; money is INR rupees.

import { csvDocument } from '../accounting/csvSafe'
import { truckFuelStats, type FuelLogLike } from '../fleetCare'
import type { FuelLogRow, TruckRow } from '../../services/agencyFleetCareApi'

export interface FuelEfficiencyReportInput {
  trucks: readonly TruckRow[]
  fuelLogs: readonly FuelLogRow[]
}

export interface FuelEfficiencyReportRow {
  truckId: string
  /** RC number when the roster knows the truck, else the raw id. */
  label: string
  fills: number
  /** Km per litre from truckFuelStats; null until the truck has a plausible segment. */
  kmPerLitre: number | null
  /** Amount-weighted rupees per litre over the truck's fills in range; null with no fills. */
  averagePricePerLitre: number | null
  totalLitres: number
  /** True only when at least three trucks have a km/L and this one sits more than fifteen percent below their median. */
  lowEfficiency: boolean
}

export interface FuelEfficiencyReport {
  /** Trucks with at least one fill, worst efficiency first; unknown km/L last. */
  rows: FuelEfficiencyReportRow[]
  /** Median of the known km per litre values; null when no truck has one. */
  fleetMedianKmPerLitre: number | null
  fleetAveragePricePerLitre: number | null
  fleetTotalLitres: number
}

const LOW_EFFICIENCY_MARGIN = 0.15
const MIN_TRUCKS_FOR_FLAG = 3
const EPSILON = 1e-9

const round2 = (n: number): number => Math.round(n * 100) / 100

const median = (values: readonly number[]): number | null => {
  if (values.length === 0) return null
  const ordered = [...values].sort((a, b) => a - b)
  const mid = Math.floor(ordered.length / 2)
  return ordered.length % 2 === 1 ? ordered[mid] : round2((ordered[mid - 1] + ordered[mid]) / 2)
}

/**
 * Per-truck fuel efficiency. Km per litre, fill counts and plausibility come from truckFuelStats
 * (every fill is a full tank, so a single fill leaves km/L null); prices and litres cover every
 * fill including the baseline one. Only trucks with at least one fill are listed, and the roster
 * supplies the labels. Malformed rows are skipped, and the function never throws.
 */
export function fuelEfficiencyReport(input: FuelEfficiencyReportInput | null | undefined): FuelEfficiencyReport {
  const trucks = input?.trucks ?? []
  const fuelLogs = input?.fuelLogs ?? []

  const labelById = new Map<string, string>()
  for (const truck of trucks) {
    if (!truck || typeof truck.id !== 'string') continue
    if (!labelById.has(truck.id)) labelById.set(truck.id, typeof truck.rc_number === 'string' ? truck.rc_number : truck.id)
  }

  // FuelLogRow is the snake_case wire row; truckFuelStats and the sums read the camelCase shape.
  const logs: FuelLogLike[] = []
  for (const row of fuelLogs) {
    if (!row || typeof row.truck_id !== 'string') continue
    logs.push({
      truckId: row.truck_id,
      filledOn: typeof row.filled_on === 'string' ? row.filled_on : '',
      odometerKm: Number.isFinite(row.odometer_km) ? row.odometer_km : 0,
      litres: Number.isFinite(row.litres) ? row.litres : 0,
      totalAmount: Number.isFinite(row.total_amount) ? row.total_amount : 0,
    })
  }

  const stats = truckFuelStats(logs)
  let fleetRupees = 0
  let fleetLitres = 0
  const rows: FuelEfficiencyReportRow[] = stats.map((stat) => {
    let rupees = 0
    let litres = 0
    for (const fill of logs) {
      if (fill.truckId !== stat.truckId) continue
      rupees += fill.totalAmount
      litres += fill.litres
    }
    fleetRupees += rupees
    fleetLitres += litres
    return {
      truckId: stat.truckId,
      label: labelById.get(stat.truckId) ?? stat.truckId,
      fills: stat.fills,
      kmPerLitre: stat.kmPerLitre,
      averagePricePerLitre: litres > 0 ? round2(rupees / litres) : null,
      totalLitres: round2(litres),
      lowEfficiency: false,
    }
  })

  const known = stats.map((s) => s.kmPerLitre).filter((k): k is number => k !== null)
  const fleetMedianKmPerLitre = median(known)
  if (fleetMedianKmPerLitre !== null && known.length >= MIN_TRUCKS_FOR_FLAG) {
    const threshold = fleetMedianKmPerLitre * (1 - LOW_EFFICIENCY_MARGIN)
    for (const row of rows) {
      if (row.kmPerLitre !== null && row.kmPerLitre + EPSILON < threshold) row.lowEfficiency = true
    }
  }

  rows.sort((a, b) => {
    if (a.kmPerLitre === null || b.kmPerLitre === null) {
      if (a.kmPerLitre === b.kmPerLitre) return a.truckId.localeCompare(b.truckId)
      return a.kmPerLitre === null ? 1 : -1
    }
    return a.kmPerLitre - b.kmPerLitre || a.truckId.localeCompare(b.truckId)
  })

  return {
    rows,
    fleetMedianKmPerLitre,
    fleetAveragePricePerLitre: fleetLitres > 0 ? round2(fleetRupees / fleetLitres) : null,
    fleetTotalLitres: round2(fleetLitres),
  }
}

const CSV_HEADER = ['Truck', 'Fills', 'Km per litre', 'Average price per litre (INR)', 'Total litres', 'Low efficiency']

/** Spreadsheet-safe CSV of the report rows; csvDocument escapes formula-shaped cells. */
export function fuelEfficiencyReportCsv(report: FuelEfficiencyReport): string {
  const rows = report.rows.map((row) => [
    row.label,
    row.fills,
    row.kmPerLitre === null ? '' : row.kmPerLitre.toFixed(2),
    row.averagePricePerLitre === null ? '' : row.averagePricePerLitre.toFixed(2),
    row.totalLitres.toFixed(2),
    row.lowEfficiency ? 'yes' : 'no',
  ])
  return csvDocument(CSV_HEADER, rows)
}
