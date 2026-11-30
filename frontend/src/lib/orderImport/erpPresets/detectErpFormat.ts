/**
 * Sniffs which export a file is, from its first bytes and header row.
 * Returns 'unknown' when no preset matches; the page then falls back to the
 * order template CSV, which reports its own missing-column errors.
 */

import { tokenizeCsv } from '../../orderImport'
import { cleanText, detectDelimiter, normalizeHeader, type ErpFormatId } from './shared'

export type DetectedErpFormat = ErpFormatId | 'unknown'

export function detectErpFormat(text: string): DetectedErpFormat {
  const body = cleanText(text)
  if (body === '') return 'unknown'

  if (body.startsWith('<')) {
    return /<(ENVELOPE|TALLYMESSAGE|VOUCHER)[\s>]/i.test(body) ? 'tally_day_book' : 'unknown'
  }

  const firstLine = body.split(/\r\n|\r|\n/, 1)[0]
  const record = tokenizeCsv(firstLine, detectDelimiter(body))[0]
  const headers = (record?.cells ?? []).map(normalizeHeader)
  const has = (...names: string[]): boolean => names.some((name) => headers.includes(name))

  if (has('clientorderref')) return 'order_csv'
  if (has('delivery', 'deliverynumber', 'outbounddelivery') && has('material', 'materialnumber', 'deliveryquantity')) {
    return 'sap_outbound_delivery'
  }
  if (has('vchno', 'vouchernumber', 'voucherno') && has('partyname', 'party', 'ledgername')) return 'busy_sale_order'
  return 'unknown'
}
