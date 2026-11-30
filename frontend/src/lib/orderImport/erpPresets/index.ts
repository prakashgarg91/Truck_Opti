/**
 * Entry point for the ERP export presets. The order import page calls
 * `parseImportSource` with the chosen (or auto-detected) format and gets the
 * same ParseResult shape that `parseOrderCsv` returns.
 */

import { parseOrderCsv, type KnownSites, type ParseResult } from '../../orderImport'

import { parseBusySaleOrder } from './busySaleOrder'
import { parseSapOutboundDelivery } from './sapOutboundDelivery'
import { parseTallyDayBook } from './tallyDayBook'
import { erpToParseResult, type ErpFormatId, type ErpParseResult } from './shared'

export { detectErpFormat, type DetectedErpFormat } from './detectErpFormat'
export { parseBusySaleOrder } from './busySaleOrder'
export { parseSapOutboundDelivery } from './sapOutboundDelivery'
export { parseTallyDayBook } from './tallyDayBook'
export { ERP_FORMAT_LABELS, type ErpFormatId, type ErpOrderRow, type ErpParseResult } from './shared'

/** Raw parse of one ERP export, before it is checked against the client's sites. */
export function parseErpExport(text: string, format: Exclude<ErpFormatId, 'order_csv'>): ErpParseResult {
  if (format === 'sap_outbound_delivery') return parseSapOutboundDelivery(text)
  if (format === 'busy_sale_order') return parseBusySaleOrder(text)
  return parseTallyDayBook(text)
}

export interface ImportSourceResult extends ParseResult {
  /** File-level notes, such as non-sales Tally vouchers that were skipped. */
  notes: string[]
}

/**
 * Parses an import file in the given format into the order import's
 * ParseResult. The order template CSV goes straight through parseOrderCsv, so
 * its validation is unchanged.
 */
export function parseImportSource(
  text: string,
  format: ErpFormatId,
  sites: KnownSites,
  options: { defaultPickupSite?: string } = {}
): ImportSourceResult {
  if (format === 'order_csv') return { ...parseOrderCsv(text, sites), notes: [] }
  const erp = parseErpExport(text, format)
  return { ...erpToParseResult(erp, sites, options), notes: erp.notes }
}

