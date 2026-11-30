/**
 * SAP outbound delivery list (transaction VL06O, or LIKP/LIPS joined into a
 * list). Accepts the tab-separated or comma-separated export. Header names are
 * matched after lower-casing and dropping punctuation, so "Ship-to party",
 * "Delivery quantity" and "Gross weight" all resolve.
 *
 * Mapping: Delivery -> order reference, Item -> line number (sequential when
 * missing), Material / Material Description -> SKU / description, Delivery
 * quantity + sales unit -> quantity and unit, Gross weight + weight unit ->
 * total kg, Name (or Ship-to party) -> drop site, Shipping point -> plant
 * (pickup, only when it matches a client pickup site), Planned GI date -> date.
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
  weightToKg,
  type ErpOrderRow,
  type ErpParseResult,
} from './shared'

const FORMAT = 'sap_outbound_delivery' as const

const ALIASES = {
  delivery: ['delivery', 'deliverynumber', 'deliveryno', 'deliverydocument', 'outbounddelivery'],
  item: ['item', 'deliveryitem', 'deliveryitemno', 'itemno', 'deliveryitemnumber'],
  shipToParty: ['shiptoparty', 'shipto', 'shiptopartynumber', 'shiptopartyno'],
  name: ['name', 'name1', 'shiptopartyname', 'customername'],
  material: ['material', 'materialnumber', 'product', 'productcode'],
  materialDescription: ['materialdescription', 'materialdesc', 'productdescription', 'materialtext', 'description'],
  quantity: ['deliveryquantity', 'quantity', 'qty', 'actualquantitydelivered', 'lfimg'],
  uom: ['salesunit', 'deliveryunit', 'unitofmeasure', 'salesunitofmeasure', 'unitofmeasurement', 'vrkme', 'meins', 'uom', 'unit'],
  grossWeight: ['grossweight', 'grosswt', 'totalweight', 'weight'],
  weightUnit: ['weightunit', 'grossweightunit', 'unitofweight', 'gewei'],
  giDate: ['plannedgidate', 'plannedgoodsissuedate', 'actualgidate', 'goodsissuedate', 'gidate'],
  shippingPoint: ['shippingpoint', 'shippingpt', 'shippoint', 'shippingplant', 'plant'],
} as const

type Field = keyof typeof ALIASES

const LABELS: Record<Field, string> = {
  delivery: 'Delivery',
  item: 'Item',
  shipToParty: 'Ship-to party',
  name: 'Name',
  material: 'Material',
  materialDescription: 'Material Description',
  quantity: 'Delivery quantity',
  uom: 'Sales unit',
  grossWeight: 'Gross weight',
  weightUnit: 'Weight unit',
  giDate: 'Planned GI date',
  shippingPoint: 'Shipping point',
}

const REQUIRED: readonly Field[] = ['delivery', 'material', 'quantity']

export function parseSapOutboundDelivery(text: string): ErpParseResult {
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
  const highestLine = new Map<string, number>()

  for (const record of records.slice(1)) {
    const get = (field: Field): string => {
      const idx = columns[field]
      return idx === undefined || idx >= record.cells.length ? '' : record.cells[idx].trim()
    }
    const errors: string[] = []
    const warnings: string[] = []

    const orderRef = get('delivery')
    if (orderRef === '') errors.push('Delivery number is missing.')

    const quantityRaw = get('quantity')
    const quantity = parseLocaleNumber(quantityRaw)
    if (quantityRaw === '') errors.push('Delivery quantity is missing.')
    else if (quantity === null || quantity <= 0) errors.push(`Delivery quantity '${quantityRaw}' must be a number greater than zero.`)

    let lineNo: number | null = null
    const itemRaw = get('item')
    if (itemRaw !== '') {
      const parsed = Number(itemRaw)
      if (Number.isInteger(parsed) && parsed > 0) lineNo = parsed
      else warnings.push(`Item '${itemRaw}' is not a whole number, so the line was numbered by position.`)
    }
    if (lineNo === null) lineNo = (highestLine.get(orderRef) ?? 0) + 1
    highestLine.set(orderRef, Math.max(highestLine.get(orderRef) ?? 0, lineNo))

    const uomRaw = get('uom')
    const uom = orderUnitFromUom(uomRaw)
    if (!uom.recognised) {
      warnings.push(
        uomRaw === ''
          ? 'Sales unit is missing, so the quantity was read as pieces.'
          : `Sales unit '${uomRaw}' is not recognised, so the quantity was read as pieces.`
      )
    }

    let totalWeightKg: number | null = null
    const weightRaw = get('grossWeight')
    if (weightRaw !== '') {
      const weight = parseLocaleNumber(weightRaw)
      const unitRaw = get('weightUnit')
      if (weight === null) {
        warnings.push(`Gross weight '${weightRaw}' is not a number, so the weight was left blank.`)
      } else {
        if (unitRaw === '') warnings.push('Weight unit is missing, so the gross weight was read as kg.')
        const kg = weightToKg(weight, unitRaw === '' ? 'kg' : unitRaw)
        if (kg === null) warnings.push(`Weight unit '${unitRaw}' is not recognised, so the weight was left blank.`)
        else totalWeightKg = kg
      }
    }

    const giRaw = get('giDate')
    const date = parseErpDate(giRaw)
    if (date === null && giRaw !== '' && !/^[0\-./]+$/.test(giRaw)) {
      warnings.push(`Planned GI date '${giRaw}' is not a valid date, so the date was left blank.`)
    }

    rows.push({
      sourceRow: record.startLine,
      orderRef,
      lineNo,
      sku: get('material'),
      description: get('materialDescription'),
      quantityRaw,
      quantity: errors.length === 0 ? quantity : null,
      unit: uom.unit,
      totalWeightKg,
      dropSite: get('name') || get('shipToParty'),
      plantSite: get('shippingPoint'),
      date,
      errors,
      warnings,
    })
  }

  return { format: FORMAT, headerErrors: [], rows, notes: [] }
}
