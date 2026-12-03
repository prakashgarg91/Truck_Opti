// Dispatch sheet for a proposed load plan: one row per order line, grouped by load, then the
// lines no truck took. Pure; the page resolves names and labels before calling it.
// CSV goes through csvDocument, so a cell starting with = + - @ cannot run as a formula.

import { csvDocument } from './accounting/csvSafe'

export interface ExportLoadLine {
  orderRef: string
  lineNo: number
  weightKg: number
  /** Volume of the whole line, when known. */
  volumeM3?: number
}

export interface ExportLoad {
  truck: string
  pickup: string
  drop: string
  totalKg: number
  utilizationPct: number
  /** Freight in rupees from the rate card, when the load is priced. */
  freightAmount: number | null
  /** Why the load has no freight figure, when it has none. */
  freightNote: string | null
  lines: ExportLoadLine[]
}

export interface ExportUnplacedLine {
  orderRef: string
  lineNo: number
  /** Plain reason, e.g. "Too heavy or too big for every selected truck". */
  reason: string
}

export const DISPATCH_HEADER = [
  'Load',
  'Truck',
  'Pickup',
  'Drop',
  'Order',
  'Line',
  'Weight (kg)',
  'Volume (m3)',
  'Load weight (kg)',
  'Capacity used (%)',
  'Freight (Rs)',
  'Note',
] as const

export type DispatchCell = string | number

const round = (n: number, places: number) => {
  const f = 10 ** places
  return Math.round(n * f) / f
}

/**
 * Rows for the sheet, header excluded. Load-level figures (load weight, capacity, freight and its
 * note) appear on the first line of each load only, so summing a column never counts a load twice.
 */
export function dispatchRows(loads: readonly ExportLoad[], unplaced: readonly ExportUnplacedLine[]): DispatchCell[][] {
  const rows: DispatchCell[][] = []
  loads.forEach((load, i) => {
    load.lines.forEach((line, j) => {
      const first = j === 0
      rows.push([
        i + 1,
        load.truck,
        load.pickup,
        load.drop,
        line.orderRef,
        line.lineNo,
        round(line.weightKg, 2),
        line.volumeM3 === undefined ? '' : round(line.volumeM3, 3),
        first ? round(load.totalKg, 2) : '',
        first ? Math.round(load.utilizationPct) : '',
        first && load.freightAmount !== null ? round(load.freightAmount, 2) : '',
        first && load.freightAmount === null && load.freightNote ? load.freightNote : '',
      ])
    })
  })
  for (const u of unplaced) {
    rows.push(['', '', '', '', u.orderRef, u.lineNo, '', '', '', '', '', `Not placed: ${u.reason}`])
  }
  return rows
}

export function dispatchCsv(loads: readonly ExportLoad[], unplaced: readonly ExportUnplacedLine[]): string {
  return csvDocument([...DISPATCH_HEADER], dispatchRows(loads, unplaced))
}

/** File name stem: "load-plan-<plan name>-<date>", the name reduced to safe characters. */
export function dispatchFileStem(planName: string, isoDate: string): string {
  const slug = planName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '')
  return slug ? `load-plan-${slug}-${isoDate}` : `load-plan-${isoDate}`
}
