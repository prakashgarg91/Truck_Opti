// Pure per-tyre report: no React, no network, no clock reads. Tyre purchase money is INR
// rupees (numeric(12,2) in the database). Life km reuses tyreLifeKm from fleetCare.ts so this
// report and the fleet-care screen agree on what a fit, a rotate and a remove mean; events are
// put into (event_on, created_at) order here because that function expects them in order.

import { csvDocument } from '../accounting/csvSafe'
import { tyreLifeKm } from '../fleetCare'
import type { TruckRow, TyreEventRow, TyreRow, TyreStatus } from '../../services/agencyFleetCareApi'

export interface TyreReportInput {
  tyres?: readonly TyreRow[]
  tyreEvents?: readonly TyreEventRow[]
  trucks?: readonly TruckRow[]
}

export interface TyreReportRow {
  tyreId: string
  serialNo: string
  brand: string
  size: string
  status: TyreStatus
  purchaseCost: number
  lifeKm: number
  /** Rupees per 1000 km. Null when the tyre has no life km yet. */
  costPerThousandKm: number | null
  /** RC of the truck the tyre is fitted on now; null while in stock or retired. */
  currentTruckRc: string | null
  /** Axle position such as FL or RR2; null while in stock or retired. */
  currentPosition: string | null
}

export interface TyreBrandSummary {
  brand: string
  /** Every tyre of the brand, including ones that have not run yet. */
  tyreCount: number
  /** Average over tyres with life km > 0. Null when none of them has run. */
  averageLifeKm: number | null
  /** Mean of the per-tyre rupees per 1000 km over tyres with life km > 0. */
  averageCostPerThousandKm: number | null
}

export interface TyreReport {
  rows: TyreReportRow[]
  brands: TyreBrandSummary[]
}

const round2 = (n: number): number => Math.round(n * 100) / 100
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const num = (v: unknown): number => (finite(v) ? v : 0)
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/**
 * One row per tyre — stock and retired tyres included, ordered by serial number — plus a
 * per-brand summary ordered by best (lowest) average cost per 1000 km, brands with no
 * measurable life last.
 *
 * Life km is tyreLifeKm applied to the tyre's events. The current truck and position come from
 * the tyre row itself, which the database keeps as the live state; a fitted truck missing from
 * the truck list simply has no RC to show. Brand averages skip tyres with no life km, so a new
 * tyre never drags its brand towards zero.
 */
export function tyreReport(input: TyreReportInput): TyreReport {
  const rcByTruckId = new Map<string, string>()
  for (const truck of input.trucks ?? []) rcByTruckId.set(truck.id, str(truck.rc_number))

  const orderedEvents = [...(input.tyreEvents ?? [])].sort(
    (a, b) => str(a.event_on).localeCompare(str(b.event_on)) || str(a.created_at).localeCompare(str(b.created_at))
  )
  const lifeByTyreId = new Map(
    tyreLifeKm(
      orderedEvents.map((e) => ({
        tyreId: str(e.tyre_id),
        event: e.event,
        truckId: e.truck_id,
        odometerKm: e.odometer_km,
        eventOn: str(e.event_on),
      }))
    ).map((l): [string, number] => [l.tyreId, l.lifeKm])
  )

  const rows: TyreReportRow[] = []
  const seenTyres = new Set<string>()
  for (const tyre of input.tyres ?? []) {
    if (seenTyres.has(tyre.id)) continue
    seenTyres.add(tyre.id)

    const purchaseCost = num(tyre.cost)
    const lifeKm = num(lifeByTyreId.get(tyre.id))
    const fitted = tyre.status === 'fitted' && tyre.truck_id !== null
    rows.push({
      tyreId: tyre.id,
      serialNo: str(tyre.serial_no),
      brand: str(tyre.brand),
      size: str(tyre.size),
      status: tyre.status,
      purchaseCost: round2(purchaseCost),
      lifeKm: round2(lifeKm),
      costPerThousandKm: lifeKm > 0 ? round2((purchaseCost / lifeKm) * 1000) : null,
      currentTruckRc: fitted ? rcByTruckId.get(tyre.truck_id ?? '') ?? null : null,
      currentPosition: fitted ? str(tyre.position) || null : null,
    })
  }
  rows.sort((a, b) => a.serialNo.localeCompare(b.serialNo) || a.tyreId.localeCompare(b.tyreId))

  const rowsByBrand = new Map<string, TyreReportRow[]>()
  for (const row of rows) {
    const list = rowsByBrand.get(row.brand) ?? []
    list.push(row)
    rowsByBrand.set(row.brand, list)
  }

  const brands: TyreBrandSummary[] = []
  for (const [brand, list] of rowsByBrand) {
    const running = list.filter((r) => r.lifeKm > 0)
    brands.push({
      brand,
      tyreCount: list.length,
      averageLifeKm: running.length > 0 ? round2(running.reduce((acc, r) => acc + r.lifeKm, 0) / running.length) : null,
      averageCostPerThousandKm:
        running.length > 0
          ? round2(running.reduce((acc, r) => acc + (r.costPerThousandKm ?? 0), 0) / running.length)
          : null,
    })
  }
  const avgCost = (b: TyreBrandSummary): number =>
    b.averageCostPerThousandKm === null ? Number.POSITIVE_INFINITY : b.averageCostPerThousandKm
  brands.sort((a, b) => avgCost(a) - avgCost(b) || a.brand.localeCompare(b.brand))

  return { rows, brands }
}

const TYRE_CSV_HEADER = [
  'Serial',
  'Brand',
  'Size',
  'Status',
  'Purchase cost (INR)',
  'Life km',
  'Cost per 1000 km (INR)',
  'Current truck',
  'Position',
]

const BRAND_CSV_HEADER = ['Brand', 'Tyres', 'Average life km', 'Average cost per 1000 km (INR)']

const money = (n: number | null): string => (n === null ? '' : n.toFixed(2))
const km = (n: number | null): string => (n === null ? '' : String(round2(n)))

/** CSV text for the report: the tyre table, a blank line, then the brand summary; formula-safe cells. */
export function tyreReportCsv(report: TyreReport): string {
  const tyreRows = report.rows.map(
    (r): (string | number)[] => [
      r.serialNo,
      r.brand,
      r.size,
      r.status,
      money(r.purchaseCost),
      km(r.lifeKm),
      money(r.costPerThousandKm),
      r.currentTruckRc ?? '',
      r.currentPosition ?? '',
    ]
  )
  const brandRows = report.brands.map(
    (b): (string | number)[] => [b.brand, b.tyreCount, km(b.averageLifeKm), money(b.averageCostPerThousandKm)]
  )
  return csvDocument(TYRE_CSV_HEADER, tyreRows) + '\r\n' + csvDocument(BRAND_CSV_HEADER, brandRows)
}
