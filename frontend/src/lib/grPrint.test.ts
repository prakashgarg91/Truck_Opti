import { describe, expect, it } from 'vitest'
import { buildGrPdf, grFileName, grSections, parseGrPrint } from './grPrint'

// OPS-11: the printable GR/LR (bilty). It prints only what agency_consignment_gr_print returned, with
// plain labels, and the existing QR payload as a QR image.

const envelope = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    ok: true,
    gr_number: 'AGY/2026-27/000123',
    status: 'created',
    created_at: '2026-12-09T05:30:00Z',
    agency: { company_name: 'Alpha Transport Pvt Ltd', gstin: '07ABCDE1234A1Z5', city: 'Delhi' },
    consignor: { client_name: 'Acme Cement', client_order_ref: 'PO-778' },
    consignee_name: 'Pune Depot Stores',
    pickups: [{ label: 'Okhla Warehouse', address: '1 Test Road', city: 'Delhi', state: 'Delhi', pincode: '110020' }],
    drops: [{ label: 'Pune Depot', address: '9 Depot Lane', city: 'Pune', state: 'Maharashtra', pincode: '411001' }],
    invoices: [{ invoice_number: 'INV-501', invoice_date: '2026-12-09', invoice_value: '75000.00', eway_bill_number: '331000000001', packages: 40 }],
    cartons: [{ description: 'Cement bags', carton_count: 40, weight_kg: '25.00' }, { description: null, carton_count: 2, weight_kg: null }],
    freight_terms: 'to_pay',
    cod_amount_paise: 1250000,
    vehicles: [{ vehicle_number: 'DL01AB1234', vehicle_type: 'eicher_14ft', driver_name: 'Ramesh Kumar' }],
    ...over,
})

describe('parseGrPrint', () => {
    it('reads a full envelope', () => {
        const p = parseGrPrint(envelope())!
        expect(p.grNumber).toBe('AGY/2026-27/000123')
        expect(p.consignor).toEqual({ clientName: 'Acme Cement', clientOrderRef: 'PO-778' })
        expect(p.invoices[0].invoiceValue).toBe(75000)
        expect(p.cartons[0]).toEqual({ description: 'Cement bags', count: 40, weightKg: 25 })
        expect(p.vehicles[0]).toEqual({ vehicleNumber: 'DL01AB1234', vehicleType: 'eicher_14ft', driverName: 'Ramesh Kumar' })
        expect(p.codAmountPaise).toBe(1250000)
    })

    it('accepts no consignee, no order, no goods and no vehicle', () => {
        const p = parseGrPrint(envelope({ consignee_name: null, consignor: null, invoices: [], cartons: [], vehicles: [] }))!
        expect(p.consigneeName).toBeNull()
        expect(p.consignor).toBeNull()
        expect(p.vehicles).toEqual([])
    })

    it('refuses anything with an unexpected shape', () => {
        expect(parseGrPrint(envelope({ gr_number: 7 }))).toBeNull()
        expect(parseGrPrint(envelope({ freight_terms: 'free' }))).toBeNull()
        expect(parseGrPrint(envelope({ vehicles: [{ vehicle_number: 5 }] }))).toBeNull()
        expect(parseGrPrint(envelope({ cartons: 'many' }))).toBeNull()
        expect(parseGrPrint(envelope({ agency: null }))).toBeNull()
    })
})

describe('grSections', () => {
    it('prints consignor, consignee, goods, freight terms and vehicle with plain labels', () => {
        const text = grSections(parseGrPrint(envelope())!).map((s) => [s.heading, ...s.lines].join('\n')).join('\n')
        expect(text).toContain('Transporter: Alpha Transport Pvt Ltd, Delhi')
        expect(text).toContain('GSTIN: 07ABCDE1234A1Z5')
        expect(text).toContain('GR / LR number: AGY/2026-27/000123')
        expect(text).toContain('GR date: 9 Dec 2026')
        expect(text).toContain('Consignor: Acme Cement')
        expect(text).toContain('Client order reference: PO-778')
        expect(text).toContain('From: Okhla Warehouse, 1 Test Road, Delhi, Delhi 110020')
        expect(text).toContain('Consignee: Pune Depot Stores')
        expect(text).toContain('To: Pune Depot, 9 Depot Lane, Pune, Maharashtra 411001')
        expect(text).toContain('Invoice INV-501, dated 2026-12-09, Rs. 75,000.00, e-way bill 331000000001, 40 packages')
        expect(text).toContain('40 x Cement bags, 25 kg each')
        expect(text).toContain('2 cartons')
        expect(text).toContain('Freight: To pay')
        expect(text).toContain('COD amount: Rs. 12,500.00')
        expect(text).toContain('Vehicle: DL01AB1234, Eicher 14ft (4T), driver Ramesh Kumar')
    })

    it('says plainly when nothing is recorded', () => {
        const p = parseGrPrint(envelope({ consignee_name: null, consignor: null, invoices: [], cartons: [], vehicles: [], cod_amount_paise: 0, freight_terms: 'paid' }))!
        const text = grSections(p).map((s) => s.lines.join('\n')).join('\n')
        expect(text).toContain('Consignee: not recorded')
        expect(text).toContain('Goods: not recorded')
        expect(text).toContain('Vehicle: not assigned')
        expect(text).toContain('Freight: Paid')
        expect(text).not.toContain('COD amount')
    })
})

describe('the GR PDF', () => {
    it('has a safe file name', () => {
        expect(grFileName('AGY/2026-27/000123')).toBe('GR-AGY-2026-27-000123.pdf')
        expect(grFileName('///')).toBe('GR-LR.pdf')
    })

    it('builds a PDF with the GR in it and draws the QR when a payload is given', async () => {
        const p = parseGrPrint(envelope())!
        const withQr = await buildGrPdf(p, 'TRKOPT:v1:AGY/2026-27/000123:c-1:tok', new Date('2026-12-09T06:00:00Z'))
        const bytes = new Uint8Array(withQr.output('arraybuffer'))
        const text = new TextDecoder('latin1').decode(bytes)
        expect(text.slice(0, 5)).toBe('%PDF-')
        expect(text).toContain('Pune Depot Stores')
        expect(text).toContain('DL01AB1234')
        expect(text).not.toContain('TRKOPT:v1')

        const withoutQr = await buildGrPdf(p, null, new Date('2026-12-09T06:00:00Z'))
        const plain = new TextDecoder('latin1').decode(new Uint8Array(withoutQr.output('arraybuffer')))
        // The QR image is many filled squares; without a payload the document is much smaller.
        expect(bytes.length).toBeGreaterThan(plain.length + 2000)
    })
})
