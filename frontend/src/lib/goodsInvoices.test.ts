import { describe, expect, it } from 'vitest'
import {
    checkDrafts,
    draftFromInvoice,
    emptyDraft,
    ewayExpiry,
    ewayExpiryAlerts,
    formatEwayBill,
    formatValidUntil,
    indiaLocalToIso,
    isoToIndiaLocal,
    worstEwayExpiry,
    formatInvoiceDate,
    formatRupeesFromPaise,
    goodsValueToPaise,
    missingEwayBill,
    normaliseEwayBill,
    summariseInvoices,
    type GoodsInvoiceDraft,
} from './goodsInvoices'

const TODAY = '2026-12-03'
const draft = (over: Partial<GoodsInvoiceDraft> = {}): GoodsInvoiceDraft => ({
    ...emptyDraft(),
    invoiceNumber: 'INV-1',
    invoiceValue: '62,500.5',
    ...over,
})

describe('e-way bill numbers', () => {
    it('drops spaces and hyphens and formats in groups of four', () => {
        expect(normaliseEwayBill(' 1234 5678-9012 ')).toBe('123456789012')
        expect(formatEwayBill('123456789012')).toBe('1234 5678 9012')
        expect(formatEwayBill('12345')).toBe('12345')
    })
})

describe('goodsValueToPaise', () => {
    it('reads rupees with commas and up to two decimals, zero included', () => {
        expect(goodsValueToPaise('62,500.5')).toBe(6250050)
        expect(goodsValueToPaise('19.99')).toBe(1999)
        expect(goodsValueToPaise('0')).toBe(0)
        expect(goodsValueToPaise('999999999999.99')).toBe(99999999999999)
    })
    it('refuses blank, negative, three decimals, words and too large', () => {
        for (const bad of ['', ' ', '-1', '1.234', 'abc', '1e5', '1000000000000']) expect(goodsValueToPaise(bad)).toBeNull()
    })
})

describe('checkDrafts', () => {
    it('turns rows into invoices and drops fully blank rows', () => {
        const r = checkDrafts(
            [draft({ invoiceDate: '2026-11-30', ewayBillNumber: '1234 5678 9012', packages: '12' }), emptyDraft(), draft({ invoiceNumber: ' INV-2 ', invoiceValue: '18000' })],
            TODAY
        )
        expect(r).toEqual({
            ok: true,
            invoices: [
                { invoiceNumber: 'INV-1', invoiceDate: '2026-11-30', invoiceValue: 62500.5, ewayBillNumber: '123456789012', packages: 12 },
                { invoiceNumber: 'INV-2', invoiceDate: null, invoiceValue: 18000, ewayBillNumber: null, packages: null },
            ],
        })
    })

    it('names the row and the box that is wrong, counting blank rows', () => {
        const cases: Array<[GoodsInvoiceDraft, string]> = [
            [draft({ invoiceNumber: '' }), 'invoice_number'],
            [draft({ invoiceNumber: 'x'.repeat(41) }), 'invoice_number'],
            [draft({ invoiceDate: '2026-02-30' }), 'invoice_date'],
            [draft({ invoiceDate: '2026-12-04' }), 'invoice_date'],
            [draft({ invoiceValue: '' }), 'invoice_value'],
            [draft({ invoiceValue: '10.555' }), 'invoice_value'],
            [draft({ ewayBillNumber: '12345678901' }), 'eway_bill_number'],
            [draft({ packages: '0' }), 'packages'],
            [draft({ packages: '2.5' }), 'packages'],
            [draft({ packages: '100000' }), 'packages'],
        ]
        for (const [row, field] of cases) {
            const r = checkDrafts([emptyDraft(), row], TODAY)
            expect(r.ok).toBe(false)
            if (!r.ok) {
                expect(r.index).toBe(2)
                expect(r.field).toBe(field)
                expect(r.message.startsWith('Invoice 2: ')).toBe(true)
            }
        }
    })

    it('refuses a repeated invoice number in any case and a repeated e-way bill', () => {
        const dupNumber = checkDrafts([draft(), draft({ invoiceNumber: 'inv-1' })], TODAY)
        expect(dupNumber.ok === false && dupNumber.index === 2 && dupNumber.field === 'invoice_number').toBe(true)
        const dupEwb = checkDrafts(
            [draft({ ewayBillNumber: '123456789012' }), draft({ invoiceNumber: 'B', ewayBillNumber: '1234-5678-9012' })],
            TODAY
        )
        expect(dupEwb.ok === false && dupEwb.index === 2 && dupEwb.field === 'eway_bill_number').toBe(true)
    })

    it('refuses more than 50 invoices', () => {
        const rows = Array.from({ length: 51 }, (_, i) => draft({ invoiceNumber: `N-${i}` }))
        const r = checkDrafts(rows, TODAY)
        expect(r.ok).toBe(false)
        expect(checkDrafts(rows.slice(0, 50), TODAY).ok).toBe(true)
    })

    it('round-trips a saved invoice through the editor unchanged', () => {
        const saved = { invoiceNumber: 'A/1', invoiceDate: '2026-11-01', invoiceValue: 62500.5, ewayBillNumber: '123456789012', packages: 3 }
        expect(checkDrafts([draftFromInvoice(saved)], TODAY)).toEqual({ ok: true, invoices: [saved] })
    })
})

describe('missingEwayBill and summariseInvoices', () => {
    const inv = (value: number, ewb: string | null = null, packages: number | null = null) => ({
        invoiceNumber: 'X', invoiceDate: null, invoiceValue: value, ewayBillNumber: ewb, packages,
    })
    it('flags only goods above ₹50,000 without an e-way bill', () => {
        expect(missingEwayBill(inv(50000))).toBe(false)
        expect(missingEwayBill(inv(50000.01))).toBe(true)
        expect(missingEwayBill(inv(80000, '123456789012'))).toBe(false)
    })
    it('adds values exactly and packages only where given', () => {
        expect(summariseInvoices([inv(0.1), inv(0.2)])).toEqual({ count: 2, totalPaise: 30, packages: null })
        expect(summariseInvoices([inv(62500.5, null, 12), inv(18000)])).toEqual({ count: 2, totalPaise: 8050050, packages: 12 })
    })
})

describe('formatting', () => {
    it('shows rupees in Indian grouping and dates as day month year', () => {
        expect(formatRupeesFromPaise(8050050)).toBe('₹80,500.50')
        expect(formatRupeesFromPaise(1800000)).toBe('₹18,000')
        expect(formatRupeesFromPaise(10000000000)).toBe('₹10,00,00,000')
        expect(formatInvoiceDate('2026-11-30')).toBe('30 Nov 2026')
    })
})

describe('e-way bill validity (#138)', () => {
    const NOW = Date.parse('2026-12-13T10:00:00+05:30')
    const inv = (until: string | undefined, ewb: string | null = '123456789012') => ({
        invoiceNumber: `I-${until}`, invoiceDate: null, invoiceValue: 1, ewayBillNumber: ewb, packages: null, ...(until ? { ewayValidUntil: until } : {}),
    })

    it('turns India time into an ISO instant and back', () => {
        expect(indiaLocalToIso('2026-12-13T23:59')).toBe('2026-12-13T23:59:00+05:30')
        expect(indiaLocalToIso('2026-02-30T10:00')).toBeNull()
        expect(indiaLocalToIso('2026-12-13 23:59')).toBeNull()
        expect(indiaLocalToIso('2026-12-13T24:00')).toBeNull()
        expect(isoToIndiaLocal('2026-12-13T18:29:00Z')).toBe('2026-12-13T23:59')
        expect(isoToIndiaLocal('nope')).toBeNull()
        expect(formatValidUntil('2026-12-13T18:29:00Z')).toBe('13 Dec 2026, 11:59 PM')
        expect(formatValidUntil('2026-12-13T06:35:00+05:30')).toBe('13 Dec 2026, 6:35 AM')
        expect(formatValidUntil('2026-12-13T00:05:00+05:30')).toBe('13 Dec 2026, 12:05 AM')
    })

    it('says expired, soon (within 12 hours) or ok', () => {
        expect(ewayExpiry('2026-12-13T09:59:00+05:30', NOW)).toBe('expired')
        expect(ewayExpiry('2026-12-13T10:00:00+05:30', NOW)).toBe('expired')
        expect(ewayExpiry('2026-12-13T22:00:00+05:30', NOW)).toBe('soon')
        expect(ewayExpiry('2026-12-13T22:01:00+05:30', NOW)).toBe('ok')
        expect(ewayExpiry('bad', NOW)).toBeNull()
    })

    it('picks the most urgent e-way bill on an LR and ignores ones without a validity', () => {
        expect(worstEwayExpiry([inv(undefined), inv('2026-12-20T10:00:00+05:30')], NOW)).toBeNull()
        const soon = worstEwayExpiry([inv('2026-12-13T20:00:00+05:30'), inv('2026-12-13T15:00:00+05:30')], NOW)
        expect(soon?.level).toBe('soon')
        expect(soon?.invoice.ewayValidUntil).toBe('2026-12-13T15:00:00+05:30')
        expect(worstEwayExpiry([inv('2026-12-13T15:00:00+05:30'), inv('2026-12-12T15:00:00+05:30')], NOW)?.level).toBe('expired')
    })

    it('lists on-road LRs only, expired first', () => {
        const invoices = new Map([
            ['a', [inv('2026-12-13T15:00:00+05:30')]],
            ['b', [inv('2026-12-12T15:00:00+05:30')]],
            ['c', [inv('2026-12-12T15:00:00+05:30')]],
        ])
        const alerts = ewayExpiryAlerts(
            [
                { id: 'a', gr_number: 'GR-A', status: 'in_transit' },
                { id: 'b', gr_number: 'GR-B', status: 'picked_up' },
                { id: 'c', gr_number: 'GR-C', status: 'delivered' },
            ],
            invoices,
            NOW
        )
        expect(alerts.map((a) => [a.grNumber, a.level])).toEqual([['GR-B', 'expired'], ['GR-A', 'soon']])
    })

    it('checks the typed validity: it needs an e-way bill and a real time', () => {
        const ok = checkDrafts([draft({ ewayBillNumber: '1234 5678 9012', ewayValidUntil: '2026-12-13T23:59' })], TODAY)
        expect(ok.ok && ok.invoices[0].ewayValidUntil).toBe('2026-12-13T23:59:00+05:30')
        for (const d of [draft({ ewayValidUntil: '2026-12-13T23:59' }), draft({ ewayBillNumber: '123456789012', ewayValidUntil: '1999-01-01T10:00' })]) {
            const r = checkDrafts([d], TODAY)
            expect(r.ok === false && r.field).toBe('eway_valid_until')
        }
        const blank = checkDrafts([draft({ ewayBillNumber: '123456789012' })], TODAY)
        expect(blank.ok && 'ewayValidUntil' in blank.invoices[0]).toBe(false)
    })
})
