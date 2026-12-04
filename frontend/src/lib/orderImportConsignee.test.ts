import { describe, expect, it } from 'vitest'
import { ORDER_CSV_TEMPLATE, parseOrderCsv } from './orderImport'
import { buildKnownSites, type PickerSite } from './orderImportPayload'

// #70 follow-up: the optional consignee columns of the sales-order CSV (consignee_name, consignee_phone).

const SITES: PickerSite[] = [
  { id: 'b', site_kind: 'bill_to', label: 'Head Office', status: 'active' },
  { id: 'd1', site_kind: 'ship_to', label: 'Retail Park North', status: 'active' },
]
const KNOWN = buildKnownSites(SITES)
const HEADER = `${ORDER_CSV_TEMPLATE.split('\n')[0]},consignee_name,consignee_phone`

/** One data row with the consignee columns set; the 20 template columns are filled as in the template. */
function row(ref: string, line: number, consigneeName: string, consigneePhone: string): string {
  return `${ref},${line},SKU-1,,2,kg,,,,,,,Head Office,Retail Park North,,,,,true,false,${consigneeName},${consigneePhone}`
}

describe('parseOrderCsv — consignee columns', () => {
  it('accepts a valid consignee and stores the phone in E.164', () => {
    const parsed = parseOrderCsv(`${HEADER}\n${row('SO-1', 1, 'Ravi Traders', '98200 11122')}`, KNOWN)
    expect(parsed.summary.errors).toBe(0)
    expect(parsed.rows[0].line?.consigneePhone).toBe('+919820011122')
    expect(parsed.rows[0].line?.consigneeName).toBe('Ravi Traders')
  })

  it('is optional: a file without the columns parses with no consignee', () => {
    const plainHeader = ORDER_CSV_TEMPLATE.split('\n')[0]
    const parsed = parseOrderCsv(`${plainHeader}\nSO-1,1,SKU-1,,2,kg,,,,,,,Head Office,Retail Park North,,,,,true,false`, KNOWN)
    expect(parsed.summary.errors).toBe(0)
    expect(parsed.rows[0].line?.consigneePhone ?? null).toBeNull()
  })

  it('refuses an invalid consignee phone on that row', () => {
    const parsed = parseOrderCsv(`${HEADER}\n${row('SO-1', 1, 'Ravi', '12345')}`, KNOWN)
    expect(parsed.rows[0].status).toBe('error')
    expect(parsed.rows[0].messages).toContain('Consignee phone is not valid.')
  })

  it('refuses a consignee name over 120 characters', () => {
    const parsed = parseOrderCsv(`${HEADER}\n${row('SO-1', 1, 'N'.repeat(121), '98200 11122')}`, KNOWN)
    expect(parsed.rows[0].status).toBe('error')
    expect(parsed.rows[0].messages).toContain('Consignee name is longer than 120 characters.')
  })

  it('refuses two different consignee phones for one order, and keeps the first', () => {
    const csv = [HEADER, row('SO-2', 1, 'Ravi', '98200 11122'), row('SO-2', 2, 'Ravi', '98200 22233')].join('\n')
    const parsed = parseOrderCsv(csv, KNOWN)
    expect(parsed.rows[0].status).not.toBe('error')
    expect(parsed.rows[1].status).toBe('error')
    expect(parsed.rows[1].messages).toContain('This order already names a different consignee phone.')
  })

  it('allows the same phone on every line of one order', () => {
    const csv = [HEADER, row('SO-3', 1, 'Ravi', '98200 11122'), row('SO-3', 2, 'Ravi', '+91 98200 11122')].join('\n')
    expect(parseOrderCsv(csv, KNOWN).summary.errors).toBe(0)
  })
})
