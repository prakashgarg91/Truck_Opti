import { describe, expect, it } from 'vitest'
import { ORDER_CSV_TEMPLATE, type KnownSites } from '../../orderImport'
import { detectErpFormat } from './detectErpFormat'
import { parseBusySaleOrder } from './busySaleOrder'
import { parseSapOutboundDelivery } from './sapOutboundDelivery'
import { parseTallyDayBook } from './tallyDayBook'
import { parseImportSource } from './index'
import { parseErpDate, parseLocaleNumber } from './shared'

// Fixtures are modelled on typical SAP VL06O, Busy register and Tally Prime
// exports. They are not copies of real customer files.

const SITES: KnownSites = {
  pickup: ['Central Warehouse', 'Plant 1000'],
  drop: ['Retail Park North', 'Mall Exit 4'],
}

const SAP_TAB = [
  'Delivery\tItem\tShip-to party\tName\tCity\tMaterial\tMaterial Description\tDelivery quantity\tSales unit\tGross weight\tWeight unit\tPlanned GI date\tShipping point',
  '80012345\t000010\t100045\tRetail Park North\tPune\tMAT-STL-12\tSteel rod 12mm\t1,200.000\tKG\t1,200.500\tKG\t12.11.2026\t1000',
  '80012345\t000020\t100045\tRetail Park North\tPune\tMAT-KIT-07\tFragile kit\t6.000\tCTN\t27.000\tKG\t12.11.2026\t1000',
  '80012346\t000010\t100078\tMall Exit 4\tMumbai\tMAT-CEM-50\tCement bag\t40.000\tBAG\t2\tTO\t20.11.2026\t9999',
  '80012347\t000010\t100099\tUnknown Co\tNagpur\tMAT-X\tThing\t5.000\tEA\t\t\t\t',
  '80012348\t000010\t100078\tMall Exit 4\tMumbai\tMAT-Y\tOther\tabc\tEA\t\t\t\t',
  '80012349\t000010\t100078\tMall Exit 4\tMumbai\tMAT-Z\tPiece item\t3.000\tEA\t\t\t31.02.2026\t',
  '',
].join('\r\n')

const SAP_COMMA_BOM = `\uFEFFDelivery,Item,Name,Material,Material Description,Delivery quantity,Sales unit,Gross weight,Weight unit,Planned GI date
80012350,10,Retail Park North,MAT-1,"Steel rod, 12mm",2,PC,50,KG,2026-11-12
`

const BUSY_CSV = [
  '\uFEFFVch No,Date,Party Name,City,Item,Qty,Unit,Weight,Weight Unit,Narration',
  'SO/24-25/0101,12-11-2026,Retail Park North,Pune,"Steel rod, 12mm",40,Pcs,1200,Kg,"Urgent, call first"',
  'SO/24-25/0101,12-11-2026,Retail Park North,Pune,Cement bag 50kg,10 Bags,,,,',
  'SO/24-25/0102,,Mall Exit 4,Mumbai,Tiles,abc,,,,',
  '',
].join('\r\n')

const TALLY_XML = `<ENVELOPE>
 <HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST></HEADER>
 <BODY><DESC/><DATA><TALLYMESSAGE>
  <VOUCHER VCHTYPE="Sales" ACTION="Create">
   <DATE>20261112</DATE>
   <VOUCHERTYPENAME>Sales</VOUCHERTYPENAME>
   <VOUCHERNUMBER>SO-101</VOUCHERNUMBER>
   <PARTYLEDGERNAME>Retail Park North</PARTYLEDGERNAME>
   <ADDRESS.LIST TYPE="String"><ADDRESS>12 Market Road</ADDRESS><ADDRESS>Pune</ADDRESS></ADDRESS.LIST>
   <ALLINVENTORYENTRIES.LIST>
    <STOCKITEMNAME>Steel rod 12mm</STOCKITEMNAME>
    <BILLEDQTY>40 Nos</BILLEDQTY>
    <RATE>100/Nos</RATE>
   </ALLINVENTORYENTRIES.LIST>
   <ALLINVENTORYENTRIES.LIST>
    <STOCKITEMNAME>Cement</STOCKITEMNAME>
    <BILLEDQTY>2.5 Tons</BILLEDQTY>
   </ALLINVENTORYENTRIES.LIST>
  </VOUCHER>
  <VOUCHER>
   <DATE>20261113</DATE>
   <VOUCHERTYPENAME>Receipt</VOUCHERTYPENAME>
   <VOUCHERNUMBER>R-1</VOUCHERNUMBER>
   <PARTYLEDGERNAME>Retail Park North</PARTYLEDGERNAME>
  </VOUCHER>
  <VOUCHER>
   <DATE>20261114</DATE>
   <VOUCHERTYPENAME>Sales Order</VOUCHERTYPENAME>
   <VOUCHERNUMBER>SO-102</VOUCHERNUMBER>
   <PARTYLEDGERNAME>Mall Exit 4</PARTYLEDGERNAME>
   <ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>Tiles</STOCKITEMNAME><BILLEDQTY>12 Boxes</BILLEDQTY></ALLINVENTORYENTRIES.LIST>
  </VOUCHER>
 </TALLYMESSAGE></DATA></BODY>
</ENVELOPE>`

describe('ERP number, date and unit helpers', () => {
  it('reads Indian, European and SAP-style numbers', () => {
    expect(parseLocaleNumber('1,25,000.5')).toBe(125000.5)
    expect(parseLocaleNumber('1,250.5')).toBe(1250.5)
    expect(parseLocaleNumber('1.250,5')).toBe(1250.5)
    expect(parseLocaleNumber('1,250')).toBe(1250)
    expect(parseLocaleNumber('2,5')).toBe(2.5)
    expect(parseLocaleNumber('40.000-')).toBe(-40)
    expect(parseLocaleNumber(' 12 ')).toBe(12)
  })

  it('returns null for text that is not a number', () => {
    expect(parseLocaleNumber('')).toBeNull()
    expect(parseLocaleNumber('abc')).toBeNull()
    expect(parseLocaleNumber('-')).toBeNull()
    expect(parseLocaleNumber('1.2.3')).toBeNull()
  })

  it('reads the date shapes these exports use and rejects impossible dates', () => {
    expect(parseErpDate('2026-11-12')).toBe('2026-11-12')
    expect(parseErpDate('20261112')).toBe('2026-11-12')
    expect(parseErpDate('12.11.2026')).toBe('2026-11-12')
    expect(parseErpDate('12-11-2026')).toBe('2026-11-12')
    expect(parseErpDate('12/11/2026')).toBe('2026-11-12')
    expect(parseErpDate('12-Nov-2026')).toBe('2026-11-12')
    expect(parseErpDate('00000000')).toBeNull()
    expect(parseErpDate('31.02.2026')).toBeNull()
    expect(parseErpDate('next tuesday')).toBeNull()
    expect(parseErpDate('')).toBeNull()
  })
})

describe('SAP outbound delivery preset', () => {
  it('maps the tab-separated delivery list to normalised rows with units converted', () => {
    const result = parseSapOutboundDelivery(SAP_TAB)
    expect(result.headerErrors).toEqual([])
    expect(result.rows.map((r) => r.sourceRow)).toEqual([2, 3, 4, 5, 6, 7])

    const steel = result.rows[0]
    expect(steel).toMatchObject({ orderRef: '80012345', lineNo: 10, sku: 'MAT-STL-12', quantity: 1200, unit: 'kg', dropSite: 'Retail Park North' })

    const kit = result.rows[1]
    expect(kit).toMatchObject({ unit: 'carton', quantity: 6, totalWeightKg: 27, plantSite: '1000' })

    const cement = result.rows[2]
    expect(cement).toMatchObject({ unit: 'piece', quantity: 40, totalWeightKg: 2000, plantSite: '9999', date: '2026-11-20' })
  })

  it('reports per-row errors for unreadable quantity and blank delivery numbers', () => {
    const result = parseSapOutboundDelivery(SAP_TAB)
    expect(result.rows[4].errors).toEqual(["Delivery quantity 'abc' must be a number greater than zero."])
    expect(result.rows[4].quantity).toBeNull()
  })

  it('warns when the planned GI date is not valid and leaves it blank', () => {
    const result = parseSapOutboundDelivery(SAP_TAB)
    expect(result.rows[5].date).toBeNull()
    expect(result.rows[5].warnings).toContain("Planned GI date '31.02.2026' is not a valid date, so the date was left blank.")
  })

  it('reads a comma-separated export with a BOM and a quoted comma in the description', () => {
    const result = parseSapOutboundDelivery(SAP_COMMA_BOM)
    expect(result.headerErrors).toEqual([])
    expect(result.rows).toHaveLength(1)
    expect(result.rows[0]).toMatchObject({ description: 'Steel rod, 12mm', unit: 'piece', totalWeightKg: 50, date: '2026-11-12', lineNo: 10 })
  })

  it('lists every missing required column', () => {
    const result = parseSapOutboundDelivery('Item,Name\n10,Retail')
    expect(result.headerErrors).toEqual([
      "Column 'Delivery' is missing.",
      "Column 'Material' is missing.",
      "Column 'Delivery quantity' is missing.",
    ])
    expect(result.rows).toEqual([])
  })

  it('reports an empty file instead of throwing', () => {
    expect(parseSapOutboundDelivery('  \r\n ').headerErrors).toEqual(['The file is empty.'])
  })
})

describe('Busy sales register preset', () => {
  it('maps CSV with a BOM, CRLF, quoted commas and unit text after the quantity', () => {
    const result = parseBusySaleOrder(BUSY_CSV)
    expect(result.headerErrors).toEqual([])
    expect(result.rows.map((r) => r.sourceRow)).toEqual([2, 3, 4])

    expect(result.rows[0]).toMatchObject({ orderRef: 'SO/24-25/0101', lineNo: 1, sku: 'Steel rod, 12mm', quantity: 40, unit: 'piece', totalWeightKg: 1200, date: '2026-11-12' })
    expect(result.rows[1]).toMatchObject({ lineNo: 2, quantity: 10, unit: 'piece', totalWeightKg: null })
  })

  it('reports a bad quantity as a row error and keeps going', () => {
    const result = parseBusySaleOrder(BUSY_CSV)
    expect(result.rows[2].errors).toEqual(["Qty 'abc' must be a number greater than zero."])
    expect(result.rows[2].date).toBeNull()
  })

  it('reports an empty file and a missing party column', () => {
    expect(parseBusySaleOrder('').headerErrors).toEqual(['The file is empty.'])
    expect(parseBusySaleOrder('Vch No,Qty,Item\n1,2,x').headerErrors).toEqual(["Column 'Party Name' is missing."])
  })
})

describe('Tally day book preset', () => {
  it('maps sales vouchers and their stock lines, skipping receipts', () => {
    const result = parseTallyDayBook(TALLY_XML)
    expect(result.headerErrors).toEqual([])
    expect(result.notes).toEqual(['1 non-sales voucher was skipped.'])
    expect(result.rows).toHaveLength(3)

    expect(result.rows[0]).toMatchObject({ orderRef: 'SO-101', lineNo: 1, sku: 'Steel rod 12mm', quantity: 40, unit: 'piece', date: '2026-11-12', dropSite: 'Retail Park North' })
    expect(result.rows[1]).toMatchObject({ orderRef: 'SO-101', lineNo: 2, sku: 'Cement', quantity: 2.5, unit: 'tonne' })
    expect(result.rows[2]).toMatchObject({ orderRef: 'SO-102', lineNo: 1, quantity: 12, unit: 'carton', date: '2026-11-14' })
  })

  it('refuses DOCTYPE and entity declarations without expanding them', () => {
    const hostile = `<!DOCTYPE ENVELOPE [<!ENTITY x SYSTEM "file:///etc/passwd">]>\n<ENVELOPE><VOUCHER><VOUCHERNUMBER>&x;</VOUCHERNUMBER></VOUCHER></ENVELOPE>`
    const result = parseTallyDayBook(hostile)
    expect(result.rows).toEqual([])
    expect(result.headerErrors[0]).toContain('refused for safety')
  })

  it('reports invalid XML, empty input and files with no vouchers', () => {
    expect(parseTallyDayBook('<ENVELOPE><VOUCHER>').headerErrors[0]).toContain('not valid Tally XML')
    expect(parseTallyDayBook('').headerErrors).toEqual(['The file is empty.'])
    expect(parseTallyDayBook('<ENVELOPE></ENVELOPE>').headerErrors[0]).toContain('No vouchers were found')
  })

  it('reports a sales voucher with no stock lines as a row error', () => {
    const xml = '<ENVELOPE><VOUCHER><VOUCHERTYPENAME>Sales</VOUCHERTYPENAME><VOUCHERNUMBER>SO-9</VOUCHERNUMBER><DATE>20261112</DATE></VOUCHER></ENVELOPE>'
    const result = parseTallyDayBook(xml)
    expect(result.rows[0].errors).toEqual(['Voucher has no stock item lines.'])
  })
})

describe('detectErpFormat', () => {
  it('recognises each export by its header or root element', () => {
    expect(detectErpFormat(SAP_TAB)).toBe('sap_outbound_delivery')
    expect(detectErpFormat(SAP_COMMA_BOM)).toBe('sap_outbound_delivery')
    expect(detectErpFormat(BUSY_CSV)).toBe('busy_sale_order')
    expect(detectErpFormat(TALLY_XML)).toBe('tally_day_book')
    expect(detectErpFormat(ORDER_CSV_TEMPLATE)).toBe('order_csv')
  })

  it('returns unknown for empty or unrelated files', () => {
    expect(detectErpFormat('')).toBe('unknown')
    expect(detectErpFormat('name,age\nAsha,31')).toBe('unknown')
    expect(detectErpFormat('<html><body>hello</body></html>')).toBe('unknown')
  })
})

describe('parseImportSource', () => {
  it('turns SAP rows into ready, warning and error rows with source row numbers', () => {
    const result = parseImportSource(SAP_TAB, 'sap_outbound_delivery', SITES, { defaultPickupSite: 'Central Warehouse' })
    expect(result.headerErrors).toEqual([])
    expect(result.rows.map((r) => [r.rowNumber, r.status])).toEqual([
      [2, 'ready'],
      [3, 'ready'],
      [4, 'ready'],
      [5, 'error'],
      [6, 'error'],
      [7, 'warning'],
    ])
    expect(result.rows[0].line).toMatchObject({ pickupSite: 'Central Warehouse', dropSite: 'Retail Park North', weightPerUnitKg: 1, unit: 'kg' })
    expect(result.rows[1].line).toMatchObject({ unit: 'carton', weightPerUnitKg: 4.5 })
    expect(result.rows[2].line).toMatchObject({ unit: 'piece', weightPerUnitKg: 50, quantity: 40 })
    expect(result.rows[3].messages).toEqual([
      'Weight is missing; the load plan will treat this line as unweighted.',
      'Drop site not found for this client.',
    ])
    expect(result.rows[4].messages).toEqual(["Delivery quantity 'abc' must be a number greater than zero."])
    expect(result.rows[5].messages).toContain("Planned GI date '31.02.2026' is not a valid date, so the date was left blank.")
    expect(result.summary).toEqual({ rows: 6, ready: 3, warnings: 1, errors: 2, duplicatesInFile: 0 })
  })

  it('uses the plant as pickup only when it matches a client pickup site', () => {
    const csv = [
      'Delivery,Item,Name,Material,Delivery quantity,Sales unit,Shipping point',
      '1,10,Retail Park North,M1,2,PC,Plant 1000',
      '2,10,Retail Park North,M2,2,PC,9999',
    ].join('\n')
    const result = parseImportSource(csv, 'sap_outbound_delivery', SITES, { defaultPickupSite: 'Central Warehouse' })
    expect(result.rows.map((r) => r.line?.pickupSite)).toEqual(['Plant 1000', 'Central Warehouse'])
  })

  it('leaves the pickup blank and reports it when no default is chosen', () => {
    const result = parseImportSource(SAP_TAB.split('\r\n').slice(0, 2).join('\r\n'), 'sap_outbound_delivery', SITES)
    expect(result.rows[0].status).toBe('error')
    expect(result.rows[0].messages).toContain('Pickup site is missing.')
  })

  it('imports Busy and Tally rows through the same validation', () => {
    const busy = parseImportSource(BUSY_CSV, 'busy_sale_order', SITES, { defaultPickupSite: 'Central Warehouse' })
    expect(busy.rows.map((r) => r.status)).toEqual(['ready', 'warning', 'error'])
    expect(busy.rows[1].messages).toContain('Weight is missing; the load plan will treat this line as unweighted.')

    const tally = parseImportSource(TALLY_XML, 'tally_day_book', SITES, { defaultPickupSite: 'Central Warehouse' })
    expect(tally.rows.map((r) => [r.rowNumber, r.status])).toEqual([
      [1, 'warning'],
      [1, 'ready'],
      [3, 'warning'],
    ])
    expect(tally.rows[1].line).toMatchObject({ unit: 'tonne', quantity: 2.5, weightPerUnitKg: 1000 })
  })

  it('passes the order template CSV straight through the existing validation', () => {
    const result = parseImportSource(ORDER_CSV_TEMPLATE, 'order_csv', SITES)
    expect(result.summary.rows).toBe(2)
  })

  it('never throws on junk input', () => {
    const junk = ['\u0000\u0001', '<<<>>>', 'a\n\n\n', '"unterminated,quote\n1,2', '\t\t\t\n\t', '<ENVELOPE><VOUCHER>']
    for (const text of junk) {
      for (const format of ['sap_outbound_delivery', 'busy_sale_order', 'tally_day_book', 'order_csv'] as const) {
        expect(() => parseImportSource(text, format, SITES)).not.toThrow()
      }
    }
  })
})
