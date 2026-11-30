/**
 * Shared types and helpers for the ERP export presets (SAP, Busy, Tally).
 *
 * Every preset turns its own export into `ErpParseResult` (one `ErpOrderRow`
 * per source row, with its own errors and warnings). `erpToParseResult` then
 * writes the rows as the order-template CSV and runs them through the existing
 * `parseOrderCsv`, so the validation and the import payload are the same ones
 * the CSV path uses. Nothing here touches the network or storage.
 */

import { ORDER_CSV_TEMPLATE, parseOrderCsv, type KnownSites, type OrderUnit, type ParseResult, type ParsedRow, type RowStatus } from '../../orderImport'

export type ErpFormatId = 'order_csv' | 'sap_outbound_delivery' | 'busy_sale_order' | 'tally_day_book'

export const ERP_FORMAT_LABELS: Readonly<Record<ErpFormatId, string>> = Object.freeze({
  order_csv: 'Order template CSV',
  sap_outbound_delivery: 'SAP delivery list',
  busy_sale_order: 'Busy sales register',
  tally_day_book: 'Tally day book',
})

export interface ErpOrderRow {
  /** Row number in the source file (line for CSV exports, voucher position for Tally XML). */
  sourceRow: number
  orderRef: string
  lineNo: number
  sku: string
  description: string
  /** Quantity as written in the source; used verbatim when it cannot be read as a number. */
  quantityRaw: string
  quantity: number | null
  unit: OrderUnit
  /** Total line weight in kg when the source gives one. */
  totalWeightKg: number | null
  /** Consignee / ship-to label. */
  dropSite: string
  /** Plant or shipping point when the source names one; matched against client pickup sites. */
  plantSite: string
  /** Planned or voucher date as YYYY-MM-DD, or null. */
  date: string | null
  /** Row-level problems that stop the row from importing. */
  errors: string[]
  /** Row-level notes that let the row import but should be reviewed. */
  warnings: string[]
}

export interface ErpParseResult {
  format: ErpFormatId
  headerErrors: string[]
  rows: ErpOrderRow[]
  /** File-level notes, such as skipped non-sales vouchers. */
  notes: string[]
}

export const EMPTY_FILE_MESSAGE = 'The file is empty.'

// ---------------------------------------------------------------- text helpers

/** Strips a leading UTF-8 BOM and surrounding whitespace. */
export function cleanText(text: string): string {
  return text.trim()
}

/** Lower-case letters and digits only, so "Ship-to party" and "shiptoparty" match. */
export function normalizeHeader(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '')
}

/** Tab when the header line has more tabs than commas, otherwise comma. */
export function detectDelimiter(text: string): string {
  const firstLine = cleanText(text).split(/\r\n|\r|\n/, 1)[0] ?? ''
  const tabs = (firstLine.match(/\t/g) ?? []).length
  const commas = (firstLine.match(/,/g) ?? []).length
  return tabs > commas ? '\t' : ','
}

/**
 * Parses a number written the way Indian and European exports write it:
 * "1,25,000.5", "1,250.5", "1.250,5", "40.000-" (SAP trailing minus), spaces.
 * Returns null when the text is not a number.
 */
export function parseLocaleNumber(raw: string): number | null {
  let value = raw.trim().replace(/\s+/g, '')
  if (value === '') return null
  let negative = false
  if (value.endsWith('-')) {
    negative = true
    value = value.slice(0, -1)
  } else if (value.startsWith('-')) {
    negative = true
    value = value.slice(1)
  }
  if (value === '') return null
  const lastComma = value.lastIndexOf(',')
  const lastDot = value.lastIndexOf('.')
  if (lastComma !== -1 && lastDot !== -1) {
    // The later separator is the decimal point; the other one is grouping.
    value = lastComma > lastDot ? value.replace(/\./g, '').replace(',', '.') : value.replace(/,/g, '')
  } else if (lastComma !== -1) {
    value = /^\d{1,3}(,\d{3})+$/.test(value) ? value.replace(/,/g, '') : value.replace(',', '.')
  }
  if (!/^\d+(\.\d+)?$/.test(value) && !/^\.\d+$/.test(value)) return null
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return null
  return negative ? -parsed : parsed
}

const MONTHS: Readonly<Record<string, number>> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
}

function isoFromParts(year: number, month: number, day: number): string | null {
  if (year < 1900 || year > 2999 || month < 1 || month > 12 || day < 1) return null
  const probe = new Date(Date.UTC(year, month - 1, day))
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/**
 * Reads the date shapes these exports use and returns YYYY-MM-DD, or null.
 * Accepts 2026-11-12, 2026/11/12, 20261112, 12.11.2026, 12-11-2026, 12/11/2026
 * (day first, as in India), and 12-Nov-2026 / 12 Nov 2026. SAP empty dates
 * (00000000) are treated as no date.
 */
export function parseErpDate(raw: string): string | null {
  const value = raw.trim()
  if (value === '' || /^0+([-./]0+)*$/.test(value)) return null
  let match = /^(\d{4})[-/.]?(\d{2})[-/.]?(\d{2})$/.exec(value)
  if (match) return isoFromParts(Number(match[1]), Number(match[2]), Number(match[3]))
  match = /^(\d{1,2})[-./ ](\d{1,2})[-./ ](\d{4})$/.exec(value)
  if (match) return isoFromParts(Number(match[3]), Number(match[2]), Number(match[1]))
  match = /^(\d{1,2})[-/ ]([A-Za-z]{3})[a-z]*[-/ ](\d{4})$/.exec(value)
  if (match) {
    const month = MONTHS[match[2].toLowerCase()]
    return month ? isoFromParts(Number(match[3]), month, Number(match[1])) : null
  }
  return null
}

// ---------------------------------------------------------------- unit helpers

const COUNT_UNIT_TO_CARTON = new Set(['ctn', 'ctns', 'carton', 'cartons', 'box', 'boxes', 'bx', 'cs', 'case', 'cases', 'pkt'])
const COUNT_UNIT_TO_PIECE = new Set([
  'ea', 'pc', 'pcs', 'piece', 'pieces', 'nos', 'no', 'number', 'numbers', 'st', 'set', 'sets', 'bag', 'bags',
  'drm', 'drum', 'drums', 'rol', 'roll', 'rolls', 'unit', 'units', 'pair', 'pairs', 'nos.', 'pcs.',
])
const TONNE_UNITS = new Set(['to', 'ton', 'tons', 'tonne', 'tonnes', 'mt'])
const KG_UNITS = new Set(['kg', 'kgs', 'kilogram', 'kilograms', 'kilo', 'kilos'])

/**
 * Maps a source unit of measure to the order unit. Unknown codes become
 * 'piece' and are reported, so no quantity is silently reinterpreted.
 */
export function orderUnitFromUom(raw: string): { unit: OrderUnit; recognised: boolean } {
  const key = raw.trim().toLowerCase()
  if (key === '') return { unit: 'piece', recognised: false }
  if (KG_UNITS.has(key)) return { unit: 'kg', recognised: true }
  if (TONNE_UNITS.has(key)) return { unit: 'tonne', recognised: true }
  if (COUNT_UNIT_TO_CARTON.has(key)) return { unit: 'carton', recognised: true }
  if (COUNT_UNIT_TO_PIECE.has(key)) return { unit: 'piece', recognised: true }
  return { unit: 'piece', recognised: false }
}

const WEIGHT_TO_KG: Readonly<Record<string, number>> = {
  kg: 1, kgs: 1, kilogram: 1, kilograms: 1,
  g: 0.001, gm: 0.001, gms: 0.001, gram: 0.001, grams: 0.001,
  to: 1000, ton: 1000, tons: 1000, tonne: 1000, tonnes: 1000, mt: 1000,
  lb: 0.45359237, lbs: 0.45359237,
}

/** Converts a weight to kg. Returns null when the unit is not a known weight unit. */
export function weightToKg(value: number, unitRaw: string): number | null {
  const factor = WEIGHT_TO_KG[unitRaw.trim().toLowerCase()]
  return factor === undefined ? null : value * factor
}

/** Splits "40 Nos" or "2.5 Tons" into the number and the unit text after it. */
export function splitQuantity(raw: string): { value: string; uom: string } {
  const trimmed = raw.trim()
  const match = /^([-+]?[\d.,\s]*\d[\d.,]*-?)\s*([A-Za-z.]*)$/.exec(trimmed)
  if (!match) return { value: trimmed, uom: '' }
  return { value: match[1].trim(), uom: match[2] }
}

// ---------------------------------------------------------------- CSV bridge

const CSV_HEADER = ORDER_CSV_TEMPLATE.split('\n')[0]

function csvCell(value: string): string {
  const flat = value.replace(/[\r\n]+/g, ' ').trim()
  return /[",]/.test(flat) ? `"${flat.replace(/"/g, '""')}"` : flat
}

function round6(value: number): number {
  return Math.round(value * 1e6) / 1e6
}

/** Pickup site for a row: the plant when it matches a client pickup site, otherwise the default. */
function resolvePickup(plant: string, sites: KnownSites, fallback: string): string {
  const key = plant.trim().toLowerCase()
  if (key !== '') {
    const match = sites.pickup.find((label) => label.trim().toLowerCase() === key)
    if (match) return match
  }
  return fallback
}

/**
 * Writes the importable rows as order-template CSV, runs parseOrderCsv on it,
 * and maps the results back to source row numbers. Rows with ERP errors never
 * reach the CSV; they come back as error rows with the ERP message.
 */
export function erpToParseResult(
  erp: ErpParseResult,
  sites: KnownSites,
  options: { defaultPickupSite?: string } = {}
): ParseResult {
  const emptySummary = { rows: 0, ready: 0, warnings: 0, errors: 0, duplicatesInFile: 0 }
  if (erp.headerErrors.length > 0) return { headerErrors: erp.headerErrors, rows: [], summary: emptySummary }

  const fallback = options.defaultPickupSite ?? ''
  const importable = erp.rows.filter((row) => row.errors.length === 0)
  const csvLines = [CSV_HEADER]
  for (const row of importable) {
    const perUnitKg =
      (row.unit === 'piece' || row.unit === 'carton') && row.totalWeightKg !== null && row.quantity && row.quantity > 0
        ? round6(row.totalWeightKg / row.quantity)
        : null
    const cells = [
      row.orderRef,
      String(row.lineNo),
      row.sku,
      row.description,
      row.quantity !== null ? String(row.quantity) : row.quantityRaw,
      row.unit,
      perUnitKg !== null ? String(perUnitKg) : '',
      perUnitKg !== null ? 'kg' : '',
      '',
      '',
      '',
      '',
      resolvePickup(row.plantSite, sites, fallback),
      row.dropSite,
      row.date ?? '',
      row.date ?? '',
      '',
      '',
      '',
      '',
    ]
    csvLines.push(cells.map(csvCell).join(','))
  }

  const parsed = parseOrderCsv(`${csvLines.join('\n')}\n`, sites)
  const rows: ParsedRow[] = []
  let index = 0
  for (const row of erp.rows) {
    if (row.errors.length > 0) {
      rows.push({ rowNumber: row.sourceRow, status: 'error', messages: [...row.errors], line: null })
      continue
    }
    const csvRow = parsed.rows[index]
    index += 1
    const messages = [...csvRow.messages, ...row.warnings]
    const status: RowStatus = csvRow.status === 'error' ? 'error' : messages.length > 0 ? 'warning' : 'ready'
    rows.push({ rowNumber: row.sourceRow, status, messages, line: status === 'error' ? null : csvRow.line })
  }

  const summary = { rows: rows.length, ready: 0, warnings: 0, errors: 0, duplicatesInFile: parsed.summary.duplicatesInFile }
  for (const row of rows) {
    if (row.status === 'ready') summary.ready += 1
    else if (row.status === 'warning') summary.warnings += 1
    else summary.errors += 1
  }
  return { headerErrors: [], rows, summary }
}

/** Empty-file result shared by the presets. */
export function emptyErpResult(format: ErpFormatId, headerErrors: string[]): ErpParseResult {
  return { format, headerErrors, rows: [], notes: [] }
}

/** Maps each field to the first header column whose normalised name is one of its aliases. */
export function findColumns<F extends string>(
  headers: readonly string[],
  aliases: Readonly<Record<F, readonly string[]>>
): Partial<Record<F, number>> {
  const out: Partial<Record<F, number>> = {}
  for (const field of Object.keys(aliases) as F[]) {
    for (const alias of aliases[field]) {
      const idx = headers.indexOf(alias)
      if (idx !== -1) {
        out[field] = idx
        break
      }
    }
  }
  return out
}

/** True for a record that is a single empty cell (a blank line in the file). */
export function isBlankRecord(cells: readonly string[]): boolean {
  return cells.length === 1 && cells[0].trim() === ''
}
