import { describe, expect, it } from 'vitest'
import { GSTR1_SHEET_NAMES, Gstr1ExportError, buildGstr1Sheets, formatGstr1Date, placeOfSupplyLabel, planGstr1, type Gstr1Invoice } from './gstr1Export'

function inv(over: Partial<Gstr1Invoice> = {}): Gstr1Invoice {
    return {
        invoiceNumber: 'INV-0001',
        issuedOn: '2026-11-05',
        status: 'issued',
        recipientGstin: '07AAACB1234C1Z5',
        recipientName: 'Bharat Steels',
        supplierStateCode: '27',
        placeOfSupplyStateCode: '07',
        gstRatePct: 5,
        reverseCharge: true,
        sacCode: '9965',
        subtotalPaise: 1000000,
        cgstPaise: 0,
        sgstPaise: 0,
        igstPaise: 0,
        totalPaise: 1000000,
        ...over,
    }
}

describe('formatGstr1Date', () => {
    it('writes the offline tool date form dd-Mon-yy', () => {
        expect(formatGstr1Date('2026-01-05')).toBe('05-Jan-26')
        expect(formatGstr1Date('2026-11-30')).toBe('30-Nov-26')
    })
})

describe('placeOfSupplyLabel', () => {
    it('writes the state code and name as the template lists them', () => {
        expect(placeOfSupplyLabel('07')).toBe('07-Delhi')
        expect(placeOfSupplyLabel('27')).toBe('27-Maharashtra')
        expect(placeOfSupplyLabel('97')).toBe('97-Other Territory')
    })
    it('refuses a code the template does not list', () => {
        expect(() => placeOfSupplyLabel('99')).toThrow(Gstr1ExportError)
    })
})

describe('planGstr1', () => {
    it('puts a reverse-charge invoice to a registered client in b2b with Reverse Charge Y and no tax', () => {
        const plan = planGstr1([inv()])
        expect(plan.b2b).toEqual([
            {
                gstin: '07AAACB1234C1Z5',
                receiverName: 'Bharat Steels',
                invoiceNumber: 'INV-0001',
                invoiceDate: '05-Nov-26',
                invoiceValue: 10000,
                placeOfSupply: '07-Delhi',
                reverseCharge: 'Y',
                rate: 5,
                taxableValue: 10000,
            },
        ])
        expect(plan.hsnB2b).toEqual([
            { hsn: '9965', rate: 5, totalValue: 10000, taxableValue: 10000, igst: 0, cgst: 0, sgst: 0 },
        ])
        expect(plan.gstr3b.reverseChargeOutwardTaxable).toBe(10000)
        expect(plan.gstr3b.taxable).toEqual({ taxableValue: 0, igst: 0, cgst: 0, sgst: 0 })
    })

    it('carries the tax of a forward-charge invoice into b2b, HSN and 3B', () => {
        const plan = planGstr1([
            inv({ reverseCharge: false, gstRatePct: 18, igstPaise: 180000, totalPaise: 1180000 }),
        ])
        expect(plan.b2b[0]).toMatchObject({ reverseCharge: 'N', rate: 18, taxableValue: 10000, invoiceValue: 11800 })
        expect(plan.hsnB2b).toEqual([
            { hsn: '9965', rate: 18, totalValue: 11800, taxableValue: 10000, igst: 1800, cgst: 0, sgst: 0 },
        ])
        expect(plan.gstr3b.taxable).toEqual({ taxableValue: 10000, igst: 1800, cgst: 0, sgst: 0 })
    })

    it('puts a no-GST invoice to an unregistered client in the exempt table, split by inter or intra state', () => {
        const plan = planGstr1([
            inv({ recipientGstin: null, gstRatePct: 0, reverseCharge: false }),
            inv({ invoiceNumber: 'INV-0002', recipientGstin: null, gstRatePct: 0, reverseCharge: false, placeOfSupplyStateCode: '27', subtotalPaise: 50000, totalPaise: 50000 }),
        ])
        expect(plan.b2b).toEqual([])
        expect(plan.exempt).toEqual([
            { description: 'Inter-State supplies to registered persons', exempted: 0 },
            { description: 'Intra-State supplies to registered persons', exempted: 0 },
            { description: 'Inter-State supplies to unregistered persons', exempted: 10000 },
            { description: 'Intra-State supplies to unregistered persons', exempted: 500 },
        ])
        expect(plan.hsnB2c).toEqual([
            { hsn: '9965', rate: 0, totalValue: 10500, taxableValue: 10500, igst: 0, cgst: 0, sgst: 0 },
        ])
        expect(plan.gstr3b.nilExempt).toBe(10500)
    })

    it('sends a large inter-state taxed invoice to an unregistered client to b2cl and the rest to b2cs by state and rate', () => {
        const plan = planGstr1([
            inv({ recipientGstin: null, reverseCharge: false, gstRatePct: 5, subtotalPaise: 12000000, igstPaise: 600000, totalPaise: 12600000 }),
            inv({ invoiceNumber: 'INV-0002', recipientGstin: null, reverseCharge: false, gstRatePct: 5, subtotalPaise: 100000, igstPaise: 5000, totalPaise: 105000 }),
            inv({ invoiceNumber: 'INV-0003', recipientGstin: null, reverseCharge: false, gstRatePct: 5, subtotalPaise: 200000, igstPaise: 10000, totalPaise: 210000 }),
        ])
        expect(plan.b2cl).toEqual([
            { invoiceNumber: 'INV-0001', invoiceDate: '05-Nov-26', invoiceValue: 126000, placeOfSupply: '07-Delhi', rate: 5, taxableValue: 120000 },
        ])
        expect(plan.b2cs).toEqual([{ type: 'OE', placeOfSupply: '07-Delhi', rate: 5, taxableValue: 3000 }])
    })

    it('leaves cancelled invoices out of the tables and counts them in the documents table', () => {
        const plan = planGstr1([
            inv({ invoiceNumber: 'INV-0010' }),
            inv({ invoiceNumber: 'INV-0002', status: 'cancelled' }),
            inv({ invoiceNumber: 'INV-0009', status: 'paid' }),
        ])
        expect(plan.b2b.map((r) => r.invoiceNumber)).toEqual(['INV-0009', 'INV-0010'])
        expect(plan.docs).toEqual([
            { nature: 'Invoices for outward supply', from: 'INV-0002', to: 'INV-0010', total: 3, cancelled: 1 },
        ])
    })

    it('gives each invoice number series its own documents row when old and new formats share a period (PR #105)', () => {
        // MONEY-1 shortened the number from INV/2026-27/000003 to INV/26-27/000004 mid-period. One range across both
        // formats came out reversed (from INV/26-27/... to INV/2026-27/...) because 26 < 2026 numerically.
        const plan = planGstr1([
            inv({ invoiceNumber: 'INV/26-27/000004', issuedOn: '2026-11-20' }),
            inv({ invoiceNumber: 'INV/2026-27/000002', issuedOn: '2026-11-03' }),
            inv({ invoiceNumber: 'INV/26-27/000010', issuedOn: '2026-11-28', status: 'cancelled' }),
            inv({ invoiceNumber: 'INV/2026-27/000003', issuedOn: '2026-11-05' }),
            inv({ invoiceNumber: 'INV/26-27/000005', issuedOn: '2026-11-21' }),
        ])
        expect(plan.docs).toEqual([
            { nature: 'Invoices for outward supply', from: 'INV/2026-27/000002', to: 'INV/2026-27/000003', total: 2, cancelled: 0 },
            { nature: 'Invoices for outward supply', from: 'INV/26-27/000004', to: 'INV/26-27/000010', total: 3, cancelled: 1 },
        ])
    })

    it('sorts a series by its serial number, not by text: 000099 comes before 000100', () => {
        const plan = planGstr1([
            inv({ invoiceNumber: 'INV/26-27/000100' }),
            inv({ invoiceNumber: 'INV/26-27/000099' }),
        ])
        expect(plan.docs).toEqual([
            { nature: 'Invoices for outward supply', from: 'INV/26-27/000099', to: 'INV/26-27/000100', total: 2, cancelled: 0 },
        ])
    })

    it('splits HSN tax into central and state tax for an intra-state forward-charge invoice', () => {
        const plan = planGstr1([
            inv({ placeOfSupplyStateCode: '27', recipientGstin: '27AAACB1234C1Z5', reverseCharge: false, gstRatePct: 18, cgstPaise: 90000, sgstPaise: 90000, totalPaise: 1180000 }),
        ])
        expect(plan.hsnB2b[0]).toMatchObject({ igst: 0, cgst: 900, sgst: 900 })
        expect(plan.gstr3b.taxable).toEqual({ taxableValue: 10000, igst: 0, cgst: 900, sgst: 900 })
    })

    it('refuses a reverse-charge invoice whose client has no GSTIN now, instead of moving it out of b2b', () => {
        expect(() => planGstr1([inv({ recipientGstin: null })])).toThrow(/INV-0001.*reverse charge.*GSTIN/)
    })

    it('refuses an invoice with tax but no GST rate', () => {
        expect(() => planGstr1([inv({ gstRatePct: 0, reverseCharge: false, igstPaise: 100 })])).toThrow(Gstr1ExportError)
    })
})

describe('buildGstr1Sheets', () => {
    it('writes every template sheet in order with the title, summary and headers in rows 1 to 4', () => {
        const sheets = buildGstr1Sheets(planGstr1([inv()]))
        expect(sheets.map((s) => s.name)).toEqual([...GSTR1_SHEET_NAMES])
        const b2b = sheets[0]
        expect(b2b.rows[0][0]).toBe('Summary For B2B, SEZ, DE (4A, 4B, 6B, 6C)')
        expect(b2b.rows[3]).toEqual([
            'GSTIN/UIN of Recipient', 'Receiver Name', 'Invoice Number', 'Invoice date', 'Invoice Value', 'Place Of Supply',
            'Reverse Charge', 'Applicable % of Tax Rate', 'Invoice Type', 'E-Commerce GSTIN', 'Rate', 'Taxable Value', 'Cess Amount',
        ])
        expect(b2b.rows[4]).toEqual([
            '07AAACB1234C1Z5', 'Bharat Steels', 'INV-0001', '05-Nov-26', 10000, '07-Delhi', 'Y', null, 'Regular B2B', null, 5, 10000, 0,
        ])
        // Summary values: recipients, invoices, invoice value, taxable value, cess.
        expect(b2b.rows[2][0]).toBe(1)
        expect(b2b.rows[2][2]).toBe(1)
        expect(b2b.rows[2][4]).toBe(10000)
        expect(b2b.rows[2][11]).toBe(10000)
    })

    it('writes the HSN row with UQC OTH-OTHERS and quantity 0 for a service', () => {
        const sheets = buildGstr1Sheets(planGstr1([inv()]))
        const hsn = sheets.find((s) => s.name === 'hsn(b2b)')!
        expect(hsn.rows[4]).toEqual(['9965', 'Goods transport agency services', 'OTH-OTHERS', 0, 10000, 5, 10000, 0, 0, 0, 0])
    })

    it('keeps empty sheets to their four template rows', () => {
        const sheets = buildGstr1Sheets(planGstr1([inv()]))
        expect(sheets.find((s) => s.name === 'cdnr')!.rows).toHaveLength(4)
        expect(sheets.find((s) => s.name === 'exp')!.rows[3][0]).toBe('Export Type')
    })
})
