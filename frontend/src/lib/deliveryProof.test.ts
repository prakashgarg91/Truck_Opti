import { describe, expect, it } from 'vitest'
import { buildProofPdf, formatIndiaTime, parseDeliveryProof, proofFileName, proofSections } from './deliveryProof'

const envelope = (over: Record<string, unknown> = {}) => ({
    ok: true,
    gr_number: 'AGY/2026-27/000123',
    status: 'delivered',
    created_at: '2026-12-01T04:30:00Z',
    agency: { company_name: 'Alpha Transport Pvt Ltd', gstin: '07ABCDE1234A1Z5', city: 'Delhi' },
    order: { client_order_ref: 'PO-77', client_name: 'Acme Foods' },
    pickups: [{ label: 'Okhla Warehouse', address: '12 Ring Road', city: 'Delhi', state: 'Delhi', pincode: '110020' }],
    drops: [{ label: 'Jaipur Depot', address: '4 MI Road', city: 'Jaipur', state: 'Rajasthan', pincode: '302001' }],
    invoices: [{ invoice_number: 'INV-9', invoice_date: '2026-11-30', invoice_value: '62500.50', eway_bill_number: '123456789012', packages: 4 }],
    delivery: { received_by: 'Suresh Kumar', condition: 'damaged', note: '2 cartons wet', code_confirmed: true, delivered_at: '2026-12-03T10:35:00Z' },
    events: [
        { status: 'created', at: '2026-12-01T04:30:00Z' },
        { status: 'delivered', at: '2026-12-03T10:35:00Z' },
    ],
    ...over,
})

describe('parseDeliveryProof', () => {
    it('reads a full envelope', () => {
        const p = parseDeliveryProof(envelope())
        expect(p?.grNumber).toBe('AGY/2026-27/000123')
        expect(p?.invoices[0].invoiceValue).toBe(62500.5)
        expect(p?.delivery).toEqual({ receivedBy: 'Suresh Kumar', condition: 'damaged', note: '2 cartons wet', codeConfirmed: true, deliveredAt: '2026-12-03T10:35:00Z' })
    })

    it('accepts no delivery record and no order', () => {
        const p = parseDeliveryProof(envelope({ delivery: null, order: null }))
        expect(p?.delivery).toBeNull()
        expect(p?.order).toBeNull()
    })

    it('refuses anything with an unexpected shape', () => {
        expect(parseDeliveryProof(envelope({ status: 'lost' }))).toBeNull()
        expect(parseDeliveryProof(envelope({ agency: {} }))).toBeNull()
        expect(parseDeliveryProof(envelope({ delivery: { received_by: 'x', condition: 'wet', code_confirmed: true, delivered_at: 'x' } }))).toBeNull()
        expect(parseDeliveryProof(envelope({ invoices: [{ invoice_number: 'A', invoice_value: 'abc' }] }))).toBeNull()
        expect(parseDeliveryProof(envelope({ events: [{ status: 'gone', at: 'x' }] }))).toBeNull()
        expect(parseDeliveryProof(envelope({ pickups: 'x' }))).toBeNull()
    })
})

describe('proofSections', () => {
    it('prints the consignment, route, goods, delivery and history in India time', () => {
        const text = proofSections(parseDeliveryProof(envelope())!)
            .map((s) => [s.heading, ...s.lines].join('\n'))
            .join('\n')
        expect(text).toContain('LR / GR number: AGY/2026-27/000123')
        expect(text).toContain('GSTIN: 07ABCDE1234A1Z5')
        expect(text).toContain('Client: Acme Foods')
        expect(text).toContain('From: Okhla Warehouse, 12 Ring Road, Delhi, Delhi 110020')
        expect(text).toContain('To: Jaipur Depot')
        expect(text).toContain('Invoice INV-9, dated 2026-11-30, Rs. 62,500.50, e-way bill 123456789012, 4 packages')
        expect(text).toContain('Received by: Suresh Kumar')
        expect(text).toContain('Condition of goods: Damaged')
        expect(text).toContain("Receiver's delivery code: confirmed")
        expect(text).toContain('Note: 2 cartons wet')
        expect(text).toContain(`Delivered on: ${formatIndiaTime('2026-12-03T10:35:00Z')}`)
        expect(formatIndiaTime('2026-12-03T10:35:00Z')).toMatch(/4:05\s?pm/i)
    })

    it('says plainly when no code was given, and when an LR was marked delivered without a record', () => {
        const noCode = proofSections(parseDeliveryProof(envelope({ delivery: { received_by: 'R', condition: 'good', note: null, code_confirmed: false, delivered_at: '2026-12-03T10:35:00Z' } }))!)
        expect(noCode.find((s) => s.heading === 'Delivery')!.lines.join(' ')).toContain('not given')
        const bare = proofSections(parseDeliveryProof(envelope({ delivery: null }))!)
        expect(bare.find((s) => s.heading === 'Delivery')!.lines[0]).toContain('without a delivery record')
        const pending = proofSections(parseDeliveryProof(envelope({ delivery: null, status: 'in_transit', events: [] }))!)
        expect(pending.find((s) => s.heading === 'Delivery')!.lines[0]).toBe('No delivery has been recorded for this LR yet.')
    })
})

describe('the PDF', () => {
    it('has a safe file name', () => {
        expect(proofFileName('AGY/2026-27/000123')).toBe('POD-AGY-2026-27-000123.pdf')
        expect(proofFileName('///')).toBe('POD-LR.pdf')
    })

    it('builds a PDF with the proof in it', async () => {
        const doc = await buildProofPdf(parseDeliveryProof(envelope())!, new Date('2026-12-03T11:00:00Z'))
        const bytes = new Uint8Array(doc.output('arraybuffer'))
        const head = new TextDecoder('latin1').decode(bytes.slice(0, 5))
        expect(head).toBe('%PDF-')
        expect(new TextDecoder('latin1').decode(bytes)).toContain('Suresh Kumar')
    })
})
