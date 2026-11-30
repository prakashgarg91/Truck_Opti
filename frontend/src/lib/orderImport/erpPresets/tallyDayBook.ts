/**
 * Tally Prime day book or sales order export (XML).
 *
 * Shape read: ENVELOPE / BODY / DATA / TALLYMESSAGE / VOUCHER, with
 * VOUCHERNUMBER, DATE (yyyymmdd), PARTYLEDGERNAME (drop site) and one
 * ALLINVENTORYENTRIES.LIST per stock line (STOCKITEMNAME, BILLEDQTY such as
 * "40 Nos" or "2.5 Tons", ACTUALQTY as fallback). Vouchers that are not sales,
 * sales orders or delivery notes are skipped and counted in the notes.
 *
 * Safety: the file is parsed with DOMParser. A DOCTYPE or entity declaration
 * is refused before parsing, so no external or internal entity is expanded.
 *
 * Limits: Tally's standard export carries no weight, so Tally lines import as
 * unweighted (the parser warns). ADDRESS.LIST is not imported because the order
 * import has no address field. Rows are numbered by voucher position, since
 * XML has no line numbers.
 */

import {
  EMPTY_FILE_MESSAGE,
  cleanText,
  emptyErpResult,
  orderUnitFromUom,
  parseErpDate,
  parseLocaleNumber,
  splitQuantity,
  type ErpOrderRow,
  type ErpParseResult,
} from './shared'

const FORMAT = 'tally_day_book' as const
const INVALID_XML = 'This file is not valid Tally XML. Export the day book or sales order register again as XML.'
const UNSAFE_XML = 'This file has a DOCTYPE or entity declaration, which is refused for safety. Export it again from Tally without one.'

/** Direct child elements with the given tag name (Tally tags are upper case). */
function childrenNamed(parent: Element, tag: string): Element[] {
  return Array.from(parent.children).filter((child) => child.tagName.toUpperCase() === tag)
}

function childText(parent: Element, tag: string): string {
  return childrenNamed(parent, tag)[0]?.textContent?.trim() ?? ''
}

function isSalesVoucher(type: string): boolean {
  if (type === '') return true
  if (/sale|delivery|challan|invoice/i.test(type)) return true
  return /order/i.test(type) && !/purchase/i.test(type)
}

export function parseTallyDayBook(text: string): ErpParseResult {
  const body = cleanText(text)
  if (body === '') return emptyErpResult(FORMAT, [EMPTY_FILE_MESSAGE])
  if (/<!(DOCTYPE|ENTITY)/i.test(body)) return emptyErpResult(FORMAT, [UNSAFE_XML])

  let doc: Document
  try {
    doc = new DOMParser().parseFromString(body, 'text/xml')
  } catch {
    return emptyErpResult(FORMAT, [INVALID_XML])
  }
  if (doc.getElementsByTagName('parsererror').length > 0) return emptyErpResult(FORMAT, [INVALID_XML])

  const vouchers = Array.from(doc.getElementsByTagName('VOUCHER'))
  if (vouchers.length === 0) {
    return emptyErpResult(FORMAT, ['No vouchers were found. Export the Tally day book or sales order register as XML.'])
  }

  const rows: ErpOrderRow[] = []
  let skipped = 0

  vouchers.forEach((voucher, index) => {
    const sourceRow = index + 1
    const type = childText(voucher, 'VOUCHERTYPENAME')
    if (!isSalesVoucher(type)) {
      skipped += 1
      return
    }

    const orderRef = childText(voucher, 'VOUCHERNUMBER')
    const dateRaw = childText(voucher, 'DATE')
    const date = parseErpDate(dateRaw)
    const warnings: string[] = []
    if (date === null && dateRaw !== '') warnings.push(`Date '${dateRaw}' is not a valid date, so the date was left blank.`)
    const dropSite = childText(voucher, 'PARTYLEDGERNAME') || childText(voucher, 'BASICBUYERNAME')

    const entries = [...childrenNamed(voucher, 'ALLINVENTORYENTRIES.LIST'), ...childrenNamed(voucher, 'INVENTORYENTRIES.LIST')]
    if (entries.length === 0) {
      rows.push({
        sourceRow,
        orderRef,
        lineNo: 1,
        sku: '',
        description: '',
        quantityRaw: '',
        quantity: null,
        unit: 'piece',
        totalWeightKg: null,
        dropSite,
        plantSite: '',
        date,
        errors: ['Voucher has no stock item lines.'],
        warnings,
      })
      return
    }

    entries.forEach((entry, entryIndex) => {
      const errors: string[] = []
      const entryWarnings = [...warnings]
      if (orderRef === '') errors.push('Voucher number is missing.')

      const stockItem = childText(entry, 'STOCKITEMNAME')
      if (stockItem === '') errors.push('Stock item name is missing.')

      const qtyText = childText(entry, 'BILLEDQTY') || childText(entry, 'ACTUALQTY')
      const split = splitQuantity(qtyText)
      const quantity = parseLocaleNumber(split.value)
      if (qtyText === '') errors.push('Billed quantity is missing.')
      else if (quantity === null || quantity <= 0) errors.push(`Billed quantity '${qtyText}' must be a number greater than zero.`)

      const uom = orderUnitFromUom(split.uom)
      if (!uom.recognised) {
        entryWarnings.push(
          split.uom === ''
            ? 'Unit is missing, so the quantity was read as pieces.'
            : `Unit '${split.uom}' is not recognised, so the quantity was read as pieces.`
        )
      }

      rows.push({
        sourceRow,
        orderRef,
        lineNo: entryIndex + 1,
        sku: stockItem,
        description: '',
        quantityRaw: split.value,
        quantity: errors.length === 0 ? quantity : null,
        unit: uom.unit,
        totalWeightKg: null,
        dropSite,
        plantSite: '',
        date,
        errors,
        warnings: entryWarnings,
      })
    })
  })

  const notes = skipped > 0 ? [`${skipped} non-sales voucher${skipped === 1 ? ' was' : 's were'} skipped.`] : []
  return { format: FORMAT, headerErrors: [], rows, notes }
}
