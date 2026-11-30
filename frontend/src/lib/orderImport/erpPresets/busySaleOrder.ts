/**
 * Busy sales order / challan register export (CSV, one row per voucher line).
 *
 * Mapping: Vch No -> order reference, Item (or Item Code) -> SKU, Item ->
 * description, Qty -> quantity (a unit typed after the number, as in "40 Pcs",
 * is used when there is no Unit column), Weight + Weight Unit -> total kg,
 * Party Name -> drop site, Date -> date. Line numbers are sequential within a
 * voucher. Narration is not imported: the order import has no note field.
 */

import { tokenizeCsv } from '../../orderImport'
import {
  EMPTY_FILE_MESSAGE,
  cleanText,
  detectDelimiter,
  emptyErpResult,
  findColumns,
  isBlankRecord,
  normalizeHeader,
  orderUnitFromUom,
  parseErpDate,
  parseLocaleNumber,
  splitQuantity,
  weightToKg,
  type ErpOrderRow,
  type ErpParseResult,
} from './shared'

const FORMAT = 'busy_sale_order' as const

const ALIASES = {
  vchNo: ['vchno', 'vouchernumber', 'voucherno', 'vchnumber', 'invoiceno', 'challanno', 'orderno', 'billno'],
  date: ['date', 'vchdate', 'voucherdate', 'invoicedate'],
  partyName: ['partyname', 'party', 'partyaccount', 'ledgername', 'customer', 'customername'],
  item: ['item', 'itemname', 'stockitem', 'product'],
  itemCode: ['itemcode', 'code', 'sku'],
  qty: ['qty', 'quantity', 'billedqty', 'nos'],
  unit: ['unit', 'uom', 'qtyunit'],
  weight: ['weight', 'grosswt', 'grossweight', 'totalweight', 'wt'],
  weightUnit: ['weightunit', 'wtunit', 'unitofweight'],
} as const

type Field = keyof typeof ALIASES

const LABELS: Record<Field, string> = {
  vchNo: 'Vch No',
  date: 'Date',
  partyName: 'Party Name',
  item: 'Item',
  itemCode: 'Item Code',
  qty: 'Qty',
  unit: 'Unit',
  weight: 'Weight',
  weightUnit: 'Weight Unit',
}

const REQUIRED: readonly Field[] = ['vchNo', 'partyName', 'item', 'qty']

export function parseBusySaleOrder(text: string): ErpParseResult {
  const body = cleanText(text)
  if (body === '') return emptyErpResult(FORMAT, [EMPTY_FILE_MESSAGE])

  const records = tokenizeCsv(body, detectDelimiter(body)).filter((record) => !isBlankRecord(record.cells))
  const headers = (records[0]?.cells ?? []).map(normalizeHeader)
  const columns = findColumns(headers, ALIASES)
  const missing = REQUIRED.filter((field) => columns[field] === undefined)
  if (missing.length > 0) {
    return emptyErpResult(FORMAT, missing.map((field) => `Column '${LABELS[field]}' is missing.`))
  }

  const rows: ErpOrderRow[] = []
  const nextLine = new Map<string, number>()

  for (const record of records.slice(1)) {
    const get = (field: Field): string => {
      const idx = columns[field]
      return idx === undefined || idx >= record.cells.length ? '' : record.cells[idx].trim()
    }
    const errors: string[] = []
    const warnings: string[] = []

    const orderRef = get('vchNo')
    if (orderRef === '') errors.push('Voucher number is missing.')

    const split = splitQuantity(get('qty'))
    const quantityRaw = split.value
    const quantity = parseLocaleNumber(quantityRaw)
    if (quantityRaw === '') errors.push('Qty is missing.')
    else if (quantity === null || quantity <= 0) errors.push(`Qty '${get('qty')}' must be a number greater than zero.`)

    const unitColumn = get('unit')
    const uomRaw = unitColumn !== '' ? unitColumn : split.uom
    const uom = orderUnitFromUom(uomRaw)
    if (!uom.recognised) {
      warnings.push(
        uomRaw === ''
          ? 'Unit is missing, so the quantity was read as pieces.'
          : `Unit '${uomRaw}' is not recognised, so the quantity was read as pieces.`
      )
    }

    // Line numbers run 1, 2, 3 inside each voucher.
    const lineNo = (nextLine.get(orderRef) ?? 0) + 1
    nextLine.set(orderRef, lineNo)

    let totalWeightKg: number | null = null
    const weightRaw = get('weight')
    if (weightRaw !== '') {
      const weight = parseLocaleNumber(weightRaw)
      const unitRaw = get('weightUnit')
      if (weight === null) {
        warnings.push(`Weight '${weightRaw}' is not a number, so the weight was left blank.`)
      } else {
        if (unitRaw === '') warnings.push('Weight unit is missing, so the weight was read as kg.')
        const kg = weightToKg(weight, unitRaw === '' ? 'kg' : unitRaw)
        if (kg === null) warnings.push(`Weight unit '${unitRaw}' is not recognised, so the weight was left blank.`)
        else totalWeightKg = kg
      }
    }

    const dateRaw = get('date')
    const date = parseErpDate(dateRaw)
    if (date === null && dateRaw !== '') {
      warnings.push(`Date '${dateRaw}' is not a valid date, so the date was left blank.`)
    }

    const item = get('item')
    rows.push({
      sourceRow: record.startLine,
      orderRef,
      lineNo,
      sku: get('itemCode') || item,
      description: get('itemCode') ? item : '',
      quantityRaw,
      quantity: errors.length === 0 ? quantity : null,
      unit: uom.unit,
      totalWeightKg,
      dropSite: get('partyName'),
      plantSite: '',
      date,
      errors,
      warnings,
    })
  }

  return { format: FORMAT, headerErrors: [], rows, notes: [] }
}
