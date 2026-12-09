import { act } from 'react'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// TO-148 Freight Invoices: loading / empty / denied / error states, list with
// status chips and outstanding, issue form (live preview, gating, exact RPC
// arguments, one key per intent), payment form (rupees to paise, overpayment,
// refusals), UPI link (never persisted) and cancel with a reason.

const h = vi.hoisted(() => ({
    listClients: vi.fn(),
    listInvoices: vi.fn(),
    listInvoiceableGrs: vi.fn(),
    getInvoiceDetail: vi.fn(),
    issueInvoice: vi.fn(),
    recordPayment: vi.fn(),
    cancelInvoice: vi.fn(),
    reversePayment: vi.fn(),
    getGstSettings: vi.fn(),
    confirmGstTreatment: vi.fn(),
    listConsignmentNumbers: vi.fn(),
    listCodCollections: vi.fn(),
    toastError: vi.fn(),
    toastSuccess: vi.fn(),
}))

vi.mock('react-hot-toast', () => ({ default: { error: h.toastError, success: h.toastSuccess } }))
vi.mock('../utils/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('../services/agencyInvoicesApi', () => ({
    agencyInvoicesApi: {
        listClients: h.listClients,
        listInvoices: h.listInvoices,
        listInvoiceableGrs: h.listInvoiceableGrs,
        getInvoiceDetail: h.getInvoiceDetail,
        issueInvoice: h.issueInvoice,
        recordPayment: h.recordPayment,
        cancelInvoice: h.cancelInvoice,
        reversePayment: h.reversePayment,
        getGstSettings: h.getGstSettings,
        confirmGstTreatment: h.confirmGstTreatment,
        listConsignmentNumbers: h.listConsignmentNumbers,
        listCodCollections: h.listCodCollections,
    },
}))

import { MemoryRouter } from 'react-router-dom'
import AgencyInvoicesPage from './AgencyInvoicesPage'
import { withGate, gateFor, sbError, SB002_ERROR } from '../components/billing/testGate'
import type { BillingGate } from '../components/billing/BillingGate'
import { UserFacingError } from '../utils/userFacingError'

// A GST-registered client, so the GST treatment applies to its lines (no client GSTIN means no GST).
const CLIENT = { id: 'c-1', client_name: 'Sri Balaji Transport', status: 'active', client_gstin: '07ABCDE1234F1Z5' }

// The agency has confirmed forward 18% with input tax credit: the figures the tests below expect.
const GST_CONFIRMED = {
    legalName: 'Test Transport Pvt Ltd',
    gstin: '27ABCDE1234F1Z5',
    state: 'Maharashtra',
    treatment: 'forward_18_itc',
    sacCode: '9965',
    confirmed: true,
    confirmedAt: '2026-12-01T00:00:00Z',
}

function invoice(over: Record<string, unknown> = {}) {
    return {
        id: 'i-1', client_id: 'c-1', invoice_number: 'INV/26-27/000001', status: 'issued',
        supplier_state_code: '27', place_of_supply_state_code: '07', gst_rate_pct: 18, reverse_charge: false,
        subtotal_paise: 100000, cgst_paise: 0, sgst_paise: 0, igst_paise: 18000, round_off_paise: 0,
        total_paise: 118000, paid_paise: 0, tds_paise: 0, version: 1, cancelled_reason: null, created_at: '2026-11-10T00:00:00Z',
        ...over,
    }
}
const DETAIL = {
    lines: [{ id: 'l-1', invoice_id: 'i-1', line_no: 1, description: 'Freight Pune to Delhi', quantity: 1, rate_paise: 100000, amount_paise: 100000 }],
    payments: [],
}

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root | null = null
let container: HTMLElement | null = null

async function mountPage(gate?: BillingGate): Promise<HTMLElement> {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        const page = createElement(MemoryRouter, null, createElement(AgencyInvoicesPage))
        root!.render(gate ? withGate(page, gate) : page)
        await new Promise((r) => setTimeout(r, 0))
    })
    return container
}

beforeEach(() => {
    vi.clearAllMocks()
    h.listClients.mockResolvedValue([CLIENT])
    h.listInvoices.mockResolvedValue([invoice()])
    h.listInvoiceableGrs.mockResolvedValue([])
    h.getInvoiceDetail.mockResolvedValue(DETAIL)
    h.getGstSettings.mockResolvedValue(GST_CONFIRMED)
    h.listConsignmentNumbers.mockResolvedValue([])
    h.listCodCollections.mockResolvedValue([])
})

afterEach(async () => {
    if (root) {
        await act(async () => root!.unmount())
        root = null
    }
    container?.remove()
    container = null
})

const q = (sel: string) => (container as HTMLElement).querySelector(sel)
const text = () => (container as HTMLElement).textContent || ''
const button = (re: RegExp) =>
    Array.from((container as HTMLElement).querySelectorAll('button')).find((b) => re.test(b.textContent || '') || re.test(b.getAttribute('aria-label') || '')) as HTMLButtonElement | undefined

async function click(b: HTMLButtonElement) {
    await act(async () => {
        b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        await new Promise((r) => setTimeout(r, 0))
    })
}
async function setValue(el: Element, value: string) {
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    await act(async () => {
        Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value)
        el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
        await new Promise((r) => setTimeout(r, 0))
    })
}
async function submit(form: Element) {
    await act(async () => {
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
        await new Promise((r) => setTimeout(r, 0))
    })
}

async function fillValidForm() {
    if (!q('[data-testid="invoice-form"]')) await click(button(/New invoice/)!)
    await setValue(q('#inv-client')!, 'c-1')
    await setValue(q('#line-desc-0')!, 'Freight Pune to Delhi')
    await setValue(q('#line-qty-0')!, '2.5')
    await setValue(q('#line-rate-0')!, '1,000.50')
    await setValue(q('#inv-supplier')!, '27')
    await setValue(q('#inv-place')!, '07')
}

async function openInvoice() {
    await click(button(/Open invoice INV/)!)
}

describe('AgencyInvoicesPage', () => {
    it('shows a busy loading state', async () => {
        h.listInvoices.mockReturnValue(new Promise(() => {}))
        await mountPage()
        expect(q('[data-testid="invoices-loading"]')?.getAttribute('aria-busy')).toBe('true')
    })

    it('shows the empty state', async () => {
        h.listInvoices.mockResolvedValue([])
        await mountPage()
        expect(q('[data-testid="invoices-empty"]')).not.toBeNull()
    })

    it('shows the denied state for a scope refusal', async () => {
        h.listInvoices.mockRejectedValue(new UserFacingError('Your access scope does not allow this action.'))
        await mountPage()
        expect(q('[data-testid="invoices-denied"]')).not.toBeNull()
    })

    it('does not report a scope refusal as an error (expected denied state)', async () => {
        const { logger } = await import('../utils/logger')
        vi.mocked(logger.error).mockClear()
        h.listInvoices.mockRejectedValue(new UserFacingError('Your access scope does not allow this action.'))
        await mountPage()
        expect(q('[data-testid="invoices-denied"]')).not.toBeNull()
        expect(logger.error).not.toHaveBeenCalled()
    })

    it('shows an error alert with a Retry that reloads once', async () => {
        h.listInvoices.mockRejectedValueOnce(new UserFacingError('Failed to load invoices'))
        await mountPage()
        expect(q('[role="alert"]')?.textContent).toContain('Failed to load invoices')
        await click(button(/^Retry/)!)
        expect(h.listInvoices).toHaveBeenCalledTimes(2)
        expect(q('[role="alert"]')).toBeNull()
    })

    it('lists invoices with a status chip and the outstanding amount in Indian grouping', async () => {
        h.listInvoices.mockResolvedValue([
            invoice({ total_paise: 12345678, paid_paise: 100000, status: 'partly_paid' }),
            invoice({ id: 'i-2', invoice_number: 'INV/26-27/000002', status: 'cancelled', total_paise: 5000 }),
        ])
        await mountPage()
        const list = q('[data-testid="invoice-list"]')!.textContent!
        expect(list).toContain('Partly paid')
        expect(list).toContain('Total ₹1,23,456.78')
        expect(list).toContain('Outstanding ₹1,22,456.78')
        expect(list).toContain('Cancelled')
        expect(list).toContain('Outstanding ₹0.00')
    })

    it('lists the invoice date in India time, as the print view does (MONEY-6)', async () => {
        // 2026-11-09T20:00Z is 01:30 IST on 10 November.
        h.listInvoices.mockResolvedValue([invoice({ created_at: '2026-11-09T20:00:00Z' })])
        await mountPage()
        expect(q('[data-testid="invoice-list"]')!.textContent).toContain('10 Nov 2026')
    })

    it('shows a live preview and gates Issue until the form is valid', async () => {
        await mountPage()
        await click(button(/New invoice/)!)
        expect(button(/^Issue invoice/)!.disabled).toBe(true)
        await fillValidForm()
        // 2.5 x 1000.50 = 2501.25, inter-state IGST 18% = 450.23 (half-up), total 2951.48
        const preview = q('[data-testid="invoice-preview"]')!.textContent!
        expect(preview).toContain('₹2,501.25')
        expect(preview).toContain('IGST 18%')
        expect(preview).toContain('₹2,951.48')
        expect(button(/^Issue invoice/)!.disabled).toBe(false)
    })

    it('issues with the exact payload, one key, and shows the server total after the single refetch', async () => {
        h.issueInvoice.mockResolvedValue({ ok: true, invoiceId: 'i-1', invoiceNumber: 'INV/26-27/000001', replay: false })
        h.listInvoices.mockResolvedValueOnce([]).mockResolvedValue([invoice({ total_paise: 295148 })])
        await mountPage()
        await fillValidForm()
        await submit(q('[data-testid="invoice-form"]')!)
        expect(h.issueInvoice).toHaveBeenCalledTimes(1)
        const arg = h.issueInvoice.mock.calls[0][0]
        expect(arg).toMatchObject({
            clientId: 'c-1', supplierState: '27', placeOfSupplyState: '07', gstRatePct: 18, reverseCharge: false, roundOff: false,
            lines: [{ description: 'Freight Pune to Delhi', quantity: 2.5, ratePaise: 100050 }],
        })
        expect(typeof arg.idempotencyKey).toBe('string')
        expect(h.toastSuccess).toHaveBeenCalledWith('Invoice issued')
        expect(h.listInvoices).toHaveBeenCalledTimes(2)
        expect(q('[data-testid="invoice-issued"]')?.textContent).toContain('Server total ₹2,951.48')
        expect(q('[data-testid="invoice-detail"]')).not.toBeNull()
    })

    it('a newly issued invoice loads its detail with the client, so the printed bill-to address is read', async () => {
        h.issueInvoice.mockResolvedValue({ ok: true, invoiceId: 'i-9', invoiceNumber: 'INV/26-27/000009', replay: false })
        // The new invoice is in the list only after the refetch, and that refetch is slow.
        let releaseList: () => void = () => {}
        h.listInvoices
            .mockResolvedValueOnce([])
            .mockImplementation(
                () => new Promise((resolve) => { releaseList = () => resolve([invoice({ id: 'i-9', invoice_number: 'INV/26-27/000009' })]) }),
            )
        await mountPage()
        await fillValidForm()
        await submit(q('[data-testid="invoice-form"]')!)
        await act(async () => {
            releaseList()
            await new Promise((r) => setTimeout(r, 0))
        })
        expect(h.getInvoiceDetail).toHaveBeenCalled()
        for (const call of h.getInvoiceDetail.mock.calls) expect(call).toEqual(['i-9', 'c-1'])
    })

    it('shows server line problems and keeps the same key for an unchanged retry', async () => {
        h.issueInvoice
            .mockResolvedValueOnce({ ok: false, error: 'invalid_line', message: 'Some line items were rejected.', problems: [{ index: 0, message: 'Description is required (max 500 characters).' }] })
            .mockResolvedValueOnce({ ok: false, error: 'invalid_total', message: 'The invoice total must be more than zero.', problems: [] })
        await mountPage()
        await fillValidForm()
        await submit(q('[data-testid="invoice-form"]')!)
        expect(q('[data-testid="invoice-issue-refused"]')?.textContent).toContain('Line 1: Description is required')
        expect(h.toastError).toHaveBeenCalledTimes(1)
        await submit(q('[data-testid="invoice-form"]')!)
        expect(h.issueInvoice.mock.calls[1][0].idempotencyKey).toBe(h.issueInvoice.mock.calls[0][0].idempotencyKey)
        await setValue(q('#line-qty-0')!, '3')
        await submit(q('[data-testid="invoice-form"]')!)
        expect(h.issueInvoice.mock.calls[2][0].idempotencyKey).not.toBe(h.issueInvoice.mock.calls[0][0].idempotencyKey)
    })

    it('shows the detail with server totals, lines and payments', async () => {
        h.getInvoiceDetail.mockResolvedValue({
            ...DETAIL,
            payments: [{ id: 'p-1', invoice_id: 'i-1', amount_paise: 50000, method: 'upi', reference: 'UTR9', received_on: '2026-11-11', created_at: '2026-11-11T00:00:00Z' }],
        })
        await mountPage()
        await openInvoice()
        expect(q('[data-testid="invoice-totals"]')?.textContent).toContain('₹1,180.00')
        expect(text()).toContain('Freight Pune to Delhi')
        expect(q('[data-testid="invoice-payments"]')?.textContent).toContain('₹500.00 · UPI · UTR9')
    })

    it('records a payment converting rupees to integer paise and refetches once', async () => {
        h.recordPayment.mockResolvedValue({ ok: true, paidPaise: 100010, status: 'partly_paid', version: 2, replay: false })
        await mountPage()
        await openInvoice()
        await setValue(q('#pay-amount')!, '1,000.10')
        await setValue(q('#pay-method')!, 'bank')
        await setValue(q('#pay-reference')!, 'UTR123')
        await setValue(q('#pay-date')!, '2026-11-11')
        const listCalls = h.listInvoices.mock.calls.length
        await submit(q('[data-testid="payment-form"]')!)
        expect(h.recordPayment).toHaveBeenCalledTimes(1)
        expect(h.recordPayment.mock.calls[0][0]).toMatchObject({
            invoiceId: 'i-1', amountPaise: 100010, method: 'bank', reference: 'UTR123', receivedOn: '2026-11-11', expectedVersion: 1,
        })
        expect(typeof h.recordPayment.mock.calls[0][0].idempotencyKey).toBe('string')
        expect(h.listInvoices.mock.calls.length).toBe(listCalls + 1)
        expect(q('[data-testid="payment-success"]')?.textContent).toContain('₹1,000.10')
    })

    it('blocks an overpayment and a bad amount before calling the server', async () => {
        await mountPage()
        await openInvoice()
        await setValue(q('#pay-amount')!, '1180.01')
        expect(button(/^Record payment/)!.disabled).toBe(true)
        expect(text()).toContain('more than the outstanding ₹1,180.00')
        await setValue(q('#pay-amount')!, '12.345')
        expect(button(/^Record payment/)!.disabled).toBe(true)
        await submit(q('[data-testid="payment-form"]')!)
        expect(h.recordPayment).not.toHaveBeenCalled()
    })

    it('records cash and TDS as separate figures; the TDS is sent in paise and the cash amount is unchanged', async () => {
        h.recordPayment.mockResolvedValue({ ok: true, paidPaise: 110000, status: 'partly_paid', version: 2, replay: false })
        await mountPage()
        await openInvoice()
        await setValue(q('#pay-amount')!, '900')
        await setValue(q('#pay-tds')!, '200')
        await setValue(q('#pay-date')!, '2026-11-11')
        await submit(q('[data-testid="payment-form"]')!)
        expect(h.recordPayment).toHaveBeenCalledTimes(1)
        expect(h.recordPayment.mock.calls[0][0]).toMatchObject({ amountPaise: 90000, tdsPaise: 20000, expectedVersion: 1 })
    })

    it('an empty TDS field is zero: the payload carries tdsPaise 0', async () => {
        h.recordPayment.mockResolvedValue({ ok: true, paidPaise: 100000, status: 'partly_paid', version: 2, replay: false })
        await mountPage()
        await openInvoice()
        await setValue(q('#pay-amount')!, '1000')
        await setValue(q('#pay-date')!, '2026-11-11')
        await submit(q('[data-testid="payment-form"]')!)
        expect(h.recordPayment.mock.calls[0][0]).toMatchObject({ amountPaise: 100000, tdsPaise: 0 })
    })

    it('blocks cash plus TDS above the outstanding balance, and a TDS that is not rupees and paise', async () => {
        await mountPage()
        await openInvoice()
        await setValue(q('#pay-amount')!, '1000')
        await setValue(q('#pay-tds')!, '200')
        expect(button(/^Record payment/)!.disabled).toBe(true)
        expect(text()).toContain('Cash and TDS together are more than the outstanding ₹1,180.00.')
        await setValue(q('#pay-tds')!, 'abc')
        expect(button(/^Record payment/)!.disabled).toBe(true)
        expect(text()).toContain('Enter the TDS in rupees and paise')
        await submit(q('[data-testid="payment-form"]')!)
        expect(h.recordPayment).not.toHaveBeenCalled()
    })

    it('the detail shows the TDS received next to the cash received', async () => {
        h.listInvoices.mockResolvedValue([invoice({ paid_paise: 110000, tds_paise: 20000, status: 'partly_paid' })])
        h.getInvoiceDetail.mockResolvedValue({
            ...DETAIL,
            payments: [{ id: 'p-1', invoice_id: 'i-1', amount_paise: 90000, tds_paise: 20000, method: 'bank', reference: 'UTR7', received_on: '2026-11-11', created_at: '2026-11-11T00:00:00Z' }],
        })
        await mountPage()
        await openInvoice()
        const totals = q('[data-testid="invoice-totals"]')?.textContent ?? ''
        expect(totals).toContain('TDS received')
        expect(totals).toContain('₹200.00')
        expect(totals).toContain('₹900.00')
        expect(q('[data-testid="invoice-payments"]')?.textContent).toContain('₹900.00 + TDS ₹200.00 · Bank transfer · UTR7')
    })

    it('explains a payment refusal in plain language', async () => {
        h.recordPayment.mockResolvedValue({ ok: false, error: 'version_conflict', message: 'This invoice changed since you opened it. Reload to continue.', currentVersion: 3 })
        await mountPage()
        await openInvoice()
        await setValue(q('#pay-amount')!, '10')
        await submit(q('[data-testid="payment-form"]')!)
        expect(q('[data-testid="payment-refused"]')?.textContent).toContain('This invoice changed')
        expect(h.toastError).toHaveBeenCalledTimes(1)
    })

    it('a dropped connection on record payment warns that it may already be recorded and refreshes the list', async () => {
        h.recordPayment.mockRejectedValue(new Error('Connection dropped'))
        await mountPage()
        await openInvoice()
        await setValue(q('#pay-amount')!, '10')
        const listCalls = h.listInvoices.mock.calls.length
        await submit(q('[data-testid="payment-form"]')!)
        expect(h.recordPayment).toHaveBeenCalledTimes(1)
        expect(q('[data-testid="payment-refused"]')?.textContent).toContain('may already be recorded')
        expect(q('[data-testid="payment-refused"]')?.textContent).toContain('Payments list')
        expect(h.listInvoices.mock.calls.length).toBe(listCalls + 1)
        expect(h.toastError).toHaveBeenCalledTimes(1)
    })

    it('builds and copies a UPI link from a VPA typed on screen, and never stores it', async () => {
        const writeText = vi.fn().mockResolvedValue(undefined)
        Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
        const setItem = vi.spyOn(Storage.prototype, 'setItem')
        await mountPage()
        await openInvoice()
        expect(q('[data-testid="upi-link"]')).toBeNull()
        await setValue(q('#upi-vpa')!, 'agency@okbank')
        await setValue(q('#upi-name')!, 'Sri Balaji')
        const link = q('[data-testid="upi-link"]')!.textContent!
        expect(link).toBe('upi://pay?pa=agency%40okbank&pn=Sri%20Balaji&am=1180.00&tn=INV%2F26-27%2F000001&cu=INR')
        await click(button(/Copy pay link/)!)
        expect(writeText).toHaveBeenCalledWith(link)
        expect(setItem).not.toHaveBeenCalled()
        setItem.mockRestore()
    })

    it('cancels an unpaid invoice only with a reason', async () => {
        h.cancelInvoice.mockResolvedValue({ ok: true, version: 2 })
        await mountPage()
        await openInvoice()
        await click(button(/^Cancel invoice/)!)
        await click(button(/Confirm cancel invoice/)!)
        expect(h.cancelInvoice).not.toHaveBeenCalled()
        expect(q('[data-testid="cancel-refused"]')?.textContent).toContain('Enter a reason')
        await setValue(q('#cancel-reason')!, 'Wrong client')
        await click(button(/Confirm cancel invoice/)!)
        expect(h.cancelInvoice).toHaveBeenCalledWith('i-1', 1, 'Wrong client')
        expect(h.toastSuccess).toHaveBeenCalledWith('Invoice cancelled')
    })

    it('offers no payment or cancel actions on a paid or cancelled invoice', async () => {
        h.listInvoices.mockResolvedValue([invoice({ status: 'paid', paid_paise: 118000 })])
        await mountPage()
        await openInvoice()
        expect(q('[data-testid="payment-form"]')).toBeNull()
        expect(q('[data-testid="cancel-section"]')).toBeNull()
    })
})

describe('AgencyInvoicesPage subscription guard', () => {
    it('shows the read-only prompt when issue is refused with SB002', async () => {
        h.issueInvoice.mockRejectedValue(sbError(SB002_ERROR))
        await mountPage()
        await fillValidForm()
        await submit(q('[data-testid="invoice-form"]')!)
        expect(q('[role="alert"]')?.textContent).toContain('read-only')
        expect(h.toastError).not.toHaveBeenCalled()
    })

    it('settle semantics: New invoice stays open in grace, locks in expired and cancelled', async () => {
        await mountPage(gateFor('grace'))
        expect(button(/New invoice/)!.disabled).toBe(false)
        await act(async () => root!.unmount())
        container?.remove()
        for (const status of ['expired', 'cancelled'] as const) {
            await mountPage(gateFor(status))
            const b = button(/New invoice/)!
            expect(b.disabled).toBe(true)
            expect(b.title).toContain('expired')
            await act(async () => root!.unmount())
        container?.remove()
        }
        await mountPage(gateFor('none'))
        expect(button(/New invoice/)!.disabled).toBe(false)
    })

    it('keeps record payment and cancel invoice open when settlement is locked', async () => {
        await mountPage(gateFor('expired'))
        await openInvoice()
        expect(q('[data-testid="payment-form"]')).not.toBeNull()
        expect(button(/^Cancel invoice/)!.disabled).toBe(false)
    })
})

describe('AgencyInvoicesPage GR shortcut, outstanding by client and CSV export', () => {
    const OTHER = { id: 'c-2', client_name: 'Other Client', status: 'active' }
    const GR_A = { consignmentId: 'g-1', grNumber: 'AGY/2026-27/000001', status: 'delivered', clientId: 'c-1' }
    const GR_B = { consignmentId: 'g-2', grNumber: 'AGY/2026-27/000002', status: 'receipt_confirmed', clientId: 'c-2' }
    const lineInputs = () => Array.from((container as HTMLElement).querySelectorAll('[data-testid="invoice-line-0"] input')) as HTMLInputElement[]

    it('opens the form for the GR client with a Freight line and leaves the rate for the user', async () => {
        h.listInvoiceableGrs.mockResolvedValue([GR_A])
        await mountPage()
        await click(button(/Create invoice from consignment AGY\/2026-27\/000001/)!)
        expect(q('[data-testid="invoice-form"]')).not.toBeNull()
        expect((q('#inv-client') as HTMLSelectElement).value).toBe('c-1')
        expect(lineInputs()[0].value).toBe('Freight for Consignment note AGY/2026-27/000001')
        expect(lineInputs()[1].value).toBe('1')
        expect(lineInputs()[2].value).toBe('')
    })

    it('refuses to replace typed lines with a GR for another client', async () => {
        h.listClients.mockResolvedValue([CLIENT, OTHER])
        h.listInvoiceableGrs.mockResolvedValue([GR_A, GR_B])
        await mountPage()
        await click(button(/Create invoice from consignment AGY\/2026-27\/000001/)!)
        await click(button(/Create invoice from consignment AGY\/2026-27\/000002/)!)
        expect(q('[data-testid="invoice-from-gr-note"]')?.textContent).toContain('another client')
        expect((q('#inv-client') as HTMLSelectElement).value).toBe('c-1')
    })

    it('shows outstanding per client from issued and partly paid invoices only, in rupees', async () => {
        h.listClients.mockResolvedValue([CLIENT, OTHER])
        h.listInvoices.mockResolvedValue([
            invoice({ id: 'i-1', client_id: 'c-1', invoice_number: 'INV/1', status: 'issued', total_paise: 118000, paid_paise: 0 }),
            invoice({ id: 'i-2', client_id: 'c-1', invoice_number: 'INV/2', status: 'partly_paid', total_paise: 50000, paid_paise: 20000 }),
            invoice({ id: 'i-3', client_id: 'c-1', invoice_number: 'INV/3', status: 'paid', total_paise: 10000, paid_paise: 10000 }),
            invoice({ id: 'i-4', client_id: 'c-2', invoice_number: 'INV/4', status: 'cancelled', total_paise: 99900, paid_paise: 0 }),
            invoice({ id: 'i-5', client_id: 'c-2', invoice_number: 'INV/5', status: 'issued', total_paise: 200000, paid_paise: 0 }),
        ])
        await mountPage()
        const box = q('[data-testid="outstanding-by-client"]') as HTMLElement
        const rows = Array.from(box.querySelectorAll('li')).map((li) => li.textContent)
        expect(rows).toEqual(['Other Client₹2,000.00', 'Sri Balaji Transport₹1,480.00'])
        expect(q('[data-testid="outstanding-total"]')?.textContent).toBe('₹3,480.00')
    })

    it('exports the visible invoice list as CSV with formula cells guarded', async () => {
        h.listClients.mockResolvedValue([CLIENT, { id: 'c-3', client_name: '=2+3 Logistics', status: 'active' }])
        h.listInvoices.mockResolvedValue([
            invoice({ client_id: 'c-3', invoice_number: 'INV/26-27/000001', status: 'issued', total_paise: 118000, paid_paise: 0 }),
        ])
        const createUrl = vi.fn((_blob: Blob) => 'blob:csv')
        const urlApi = URL as unknown as Record<string, unknown>
        urlApi.createObjectURL = createUrl
        urlApi.revokeObjectURL = vi.fn()
        const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
        try {
            await mountPage()
            await click(button(/Export CSV/)!)
            expect(clickSpy).toHaveBeenCalled()
            const blob = createUrl.mock.calls[0][0] as Blob
            const csv = (await new Promise<string>((resolve, reject) => {
                const reader = new FileReader()
                reader.onload = () => resolve(String(reader.result))
                reader.onerror = () => reject(reader.error)
                reader.readAsText(blob)
            })).replace(String.fromCharCode(0xfeff), '')
            const lines = csv.trimEnd().split('\r\n')
            expect(lines[0]).toBe('Invoice,Client,Status,Issued on,Total (INR),Received (INR),TDS (INR),Outstanding (INR)')
            expect(lines[1]).toBe("INV/26-27/000001,'=2+3 Logistics,Issued,2026-11-10,1180.00,0.00,0.00,1180.00")
        } finally {
            clickSpy.mockRestore()
            delete urlApi.createObjectURL
            delete urlApi.revokeObjectURL
        }
    })

    it('dates a CSV row by its India calendar day, not the UTC day (MONEY-6)', async () => {
        // 2026-11-09T20:00Z is 01:30 IST on 10 November.
        h.listInvoices.mockResolvedValue([invoice({ created_at: '2026-11-09T20:00:00Z' })])
        const createUrl = vi.fn((_blob: Blob) => 'blob:csv')
        const urlApi = URL as unknown as Record<string, unknown>
        urlApi.createObjectURL = createUrl
        urlApi.revokeObjectURL = vi.fn()
        const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
        try {
            await mountPage()
            await click(button(/Export CSV/)!)
            const blob = createUrl.mock.calls[0][0] as Blob
            const csv = await new Promise<string>((resolve) => {
                const reader = new FileReader()
                reader.onload = () => resolve(String(reader.result))
                reader.readAsText(blob)
            })
            expect(csv.trimEnd().split('\r\n')[1].split(',')[3]).toBe('2026-11-10')
        } finally {
            clickSpy.mockRestore()
            delete urlApi.createObjectURL
            delete urlApi.revokeObjectURL
        }
    })

    it('disables the CSV export when there are no invoices', async () => {
        h.listInvoices.mockResolvedValue([])
        await mountPage()
        expect(button(/Export CSV/)!.disabled).toBe(true)
    })
})

describe('AgencyInvoicesPage consignment link', () => {
    const GR_A = { consignmentId: 'g-1', grNumber: 'AGY/2026-27/000001', status: 'delivered', clientId: 'c-1' }
    const GR_C = { consignmentId: 'g-3', grNumber: 'AGY/2026-27/000003', status: 'delivered', clientId: 'c-1' }

    async function startFromGr(gr: typeof GR_A) {
        await click(button(new RegExp(`Create invoice from consignment ${gr.grNumber.replace(/\//g, '\\/')}`))!)
        await setValue(q('[data-testid="invoice-line-0"]')!.querySelectorAll('input')[2], '1,000')
        await setValue(q('#inv-supplier')!, '27')
        await setValue(q('#inv-place')!, '27')
    }

    it('the shortcut sends the consignment id with the issue request', async () => {
        h.listInvoiceableGrs.mockResolvedValue([GR_A])
        h.issueInvoice.mockResolvedValue({ ok: true, invoiceId: 'i-2', invoiceNumber: 'INV/2', replay: false })
        await mountPage()
        await startFromGr(GR_A)
        await submit(q('[data-testid="invoice-form"]')!)
        expect(h.issueInvoice.mock.calls[0][0]).toMatchObject({ clientId: 'c-1', consignmentId: 'g-1' })
    })

    it('a free-form invoice sends no consignment id', async () => {
        h.listInvoiceableGrs.mockResolvedValue([GR_A])
        h.issueInvoice.mockResolvedValue({ ok: true, invoiceId: 'i-2', invoiceNumber: 'INV/2', replay: false })
        await mountPage()
        await fillValidForm()
        await submit(q('[data-testid="invoice-form"]')!)
        expect(h.issueInvoice.mock.calls[0][0].consignmentId ?? null).toBeNull()
    })

    it('a GR that already has a live invoice is marked Invoiced with a link and no create button', async () => {
        h.listInvoiceableGrs.mockResolvedValue([GR_A])
        h.listInvoices.mockResolvedValue([invoice({ id: 'i-7', invoice_number: 'INV/26-27/000007', consignment_id: 'g-1' })])
        await mountPage()
        expect(q('[data-testid="gr-invoiced"]')?.textContent).toContain('Invoiced')
        expect(q('[data-testid="gr-invoiced"]')?.textContent).toContain('INV/26-27/000007')
        expect(button(/Create invoice from consignment AGY/)).toBeUndefined()
        await click(button(/Open invoice INV\/26-27\/000007 for GR/)!)
        expect(h.getInvoiceDetail).toHaveBeenCalledWith('i-7', 'c-1')
    })

    it('a cancelled invoice frees the GR: the create button is back', async () => {
        h.listInvoiceableGrs.mockResolvedValue([GR_A])
        h.listInvoices.mockResolvedValue([invoice({ status: 'cancelled', consignment_id: 'g-1' })])
        await mountPage()
        expect(q('[data-testid="gr-invoiced"]')).toBeNull()
        expect(button(/Create invoice from consignment AGY/)).toBeDefined()
    })

    it('consignment_already_invoiced shows a calm notice with a link to the existing invoice, not an error toast', async () => {
        h.listInvoiceableGrs.mockResolvedValue([GR_A])
        h.issueInvoice.mockResolvedValue({
            ok: false, error: 'consignment_already_invoiced', message: 'This consignment already has an invoice. Open it instead of issuing another.',
            problems: [], invoiceId: 'i-7', invoiceNumber: 'INV/26-27/000007',
        })
        h.listInvoices.mockResolvedValueOnce([]).mockResolvedValue([invoice({ id: 'i-7', invoice_number: 'INV/26-27/000007', consignment_id: 'g-1' })])
        await mountPage()
        await startFromGr(GR_A)
        await submit(q('[data-testid="invoice-form"]')!)
        expect(q('[data-testid="invoice-issue-refused"]')?.textContent).toContain('already has an invoice')
        expect(h.toastError).not.toHaveBeenCalled()
        expect(q('[data-testid="gr-invoiced"]')).not.toBeNull()
        await click(q('[data-testid="open-existing-invoice"]') as HTMLButtonElement)
        expect(h.getInvoiceDetail).toHaveBeenCalledWith('i-7', 'c-1')
        expect(q('[data-testid="invoice-form"]')).toBeNull()
    })

    it('other refusals still use the error toast', async () => {
        h.listInvoiceableGrs.mockResolvedValue([GR_A])
        h.issueInvoice.mockResolvedValue({ ok: false, error: 'consignment_not_found', message: 'This consignment could not be found. Reload the page and choose it again.', problems: [] })
        await mountPage()
        await startFromGr(GR_A)
        await submit(q('[data-testid="invoice-form"]')!)
        expect(h.toastError).toHaveBeenCalledWith('This consignment could not be found. Reload the page and choose it again.')
    })

    it('one invoice bills one GR: a second GR is refused while the first is linked', async () => {
        h.listInvoiceableGrs.mockResolvedValue([GR_A, GR_C])
        await mountPage()
        await click(button(/Create invoice from consignment AGY\/2026-27\/000001/)!)
        await click(button(/Create invoice from consignment AGY\/2026-27\/000003/)!)
        expect(q('[data-testid="invoice-from-gr-note"]')?.textContent).toContain('One invoice bills one consignment')
    })

    it('the link is dropped when the client is changed away from the GR client', async () => {
        h.listClients.mockResolvedValue([CLIENT, { id: 'c-2', client_name: 'Other Client', status: 'active' }])
        h.listInvoiceableGrs.mockResolvedValue([GR_A])
        h.issueInvoice.mockResolvedValue({ ok: true, invoiceId: 'i-2', invoiceNumber: 'INV/2', replay: false })
        await mountPage()
        await startFromGr(GR_A)
        await setValue(q('#inv-client')!, 'c-2')
        // MONEY-2: c-2 has no GSTIN, so its place of supply is typed.
        await setValue(q('#inv-place')!, '07')
        await submit(q('[data-testid="invoice-form"]')!)
        expect(h.issueInvoice.mock.calls[0][0].consignmentId ?? null).toBeNull()
    })
})

describe('AgencyInvoicesPage agency with no GSTIN (MONEY-3)', () => {
    const UNREGISTERED = { ...GST_CONFIRMED, gstin: null }

    it('offers only reverse charge in the GST dialog and says why', async () => {
        h.getGstSettings.mockResolvedValue({ ...UNREGISTERED, treatment: 'rcm_5', confirmed: false, confirmedAt: null })
        await mountPage()
        await click(button(/Review GST treatment/)!)
        const values = Array.from(document.querySelectorAll('input[name="gst-treatment"]')).map((r) => (r as HTMLInputElement).value)
        expect(values).toEqual(['rcm_5'])
        expect(q('[data-testid="gst-forward-needs-gstin"]')?.textContent).toContain('GSTIN')
    })

    it('pre-selects reverse charge when a forward treatment was confirmed without a GSTIN', async () => {
        h.getGstSettings.mockResolvedValue(UNREGISTERED)
        await mountPage()
        await click(button(/New invoice/)!)
        await click(button(/Change GST treatment/)!)
        expect((q('input[name="gst-treatment"]:checked') as HTMLInputElement | null)?.value).toBe('rcm_5')
    })

    it('blocks Issue while the confirmed treatment charges GST and the agency has no GSTIN', async () => {
        h.getGstSettings.mockResolvedValue(UNREGISTERED)
        await mountPage()
        await fillValidForm()
        expect(button(/^Issue invoice/)!.disabled).toBe(true)
        expect(text()).toContain('Your agency has no GSTIN')
        await submit(q('[data-testid="invoice-form"]')!)
        expect(h.issueInvoice).not.toHaveBeenCalled()
    })

    it('a registered agency still sees all three treatments', async () => {
        h.getGstSettings.mockResolvedValue({ ...GST_CONFIRMED, confirmed: false, confirmedAt: null })
        await mountPage()
        await click(button(/Review GST treatment/)!)
        expect(document.querySelectorAll('input[name="gst-treatment"]').length).toBe(3)
        expect(q('[data-testid="gst-forward-needs-gstin"]')).toBeNull()
    })
})

describe('AgencyInvoicesPage printed invoice (MONEY-5)', () => {
    const PRINTABLE = {
        supplier_gstin: '27ABCDE1234F1Z5', recipient_gstin: '07ABCDE1234F1Z5', recipient_gstin_recorded: true,
        created_at: '2026-11-09T20:00:00Z',
    }
    const header = () => q('[data-testid="invoice-print-header"]') as HTMLElement | null

    beforeEach(() => {
        h.getGstSettings.mockResolvedValue({ ...GST_CONFIRMED, address: '12 Ring Road, Pune 411001' })
        h.getInvoiceDetail.mockResolvedValue({ ...DETAIL, billTo: '5 MG Road, Delhi 110001' })
        h.listInvoices.mockResolvedValue([invoice(PRINTABLE)])
    })

    it('loads the detail with the client id so the bill-to address can be read', async () => {
        await mountPage()
        await openInvoice()
        expect(h.getInvoiceDetail).toHaveBeenCalledWith('i-1', 'c-1')
    })

    it('shows the Tax Invoice title, IST invoice date, both parties and the place of supply by state name', async () => {
        await mountPage()
        await openInvoice()
        const t = header()!.textContent || ''
        expect(t).toContain('Tax Invoice')
        expect(t).toContain('INV/26-27/000001')
        // 2026-11-09T20:00Z is 10 November in India.
        expect(t).toContain('10 Nov 2026')
        expect(t).toContain('Test Transport Pvt Ltd')
        expect(t).toContain('12 Ring Road, Pune 411001')
        expect(t).toContain('27ABCDE1234F1Z5')
        expect(t).toContain('27-Maharashtra')
        expect(t).toContain('Sri Balaji Transport')
        expect(t).toContain('5 MG Road, Delhi 110001')
        expect(t).toContain('07ABCDE1234F1Z5')
        expect(t).toContain('Place of supply')
        expect(t).toContain('07-Delhi')
    })

    it('says plainly when an address is not recorded, and never invents one', async () => {
        h.getGstSettings.mockResolvedValue({ ...GST_CONFIRMED, address: null })
        h.getInvoiceDetail.mockResolvedValue({ ...DETAIL, billTo: null })
        await mountPage()
        await openInvoice()
        const t = header()!.textContent || ''
        expect((t.match(/Address not recorded/g) || []).length).toBe(2)
    })

    it('an invoice issued with no agency GSTIN is not titled Tax Invoice', async () => {
        h.listInvoices.mockResolvedValue([invoice({ ...PRINTABLE, supplier_gstin: null })])
        await mountPage()
        await openInvoice()
        const t = header()!.textContent || ''
        expect(t).not.toContain('Tax Invoice')
        expect(t).toContain('Invoice')
        expect(t).toContain('Not registered for GST')
    })

    it('prints the supplier name and address stored at issue, not the agency settings of today', async () => {
        h.listInvoices.mockResolvedValue([
            invoice({ ...PRINTABLE, supplier_legal_name: 'Old Name Roadlines', supplier_address: '1 Old Lane, Pune 411002' }),
        ])
        await mountPage()
        await openInvoice()
        const supplier = (q('[data-testid="invoice-supplier"]')!.textContent || '')
        expect(supplier).toContain('Old Name Roadlines')
        expect(supplier).toContain('1 Old Lane, Pune 411002')
        expect(supplier).not.toContain('Test Transport Pvt Ltd')
        expect(supplier).not.toContain('12 Ring Road')
    })

    it('an invoice stored with no supplier address says so, even when the agency has one today', async () => {
        h.listInvoices.mockResolvedValue([invoice({ ...PRINTABLE, supplier_legal_name: 'Old Name Roadlines', supplier_address: null })])
        await mountPage()
        await openInvoice()
        const supplier = (q('[data-testid="invoice-supplier"]')!.textContent || '')
        expect(supplier).toContain('Address not recorded')
        expect(supplier).not.toContain('12 Ring Road')
    })

    it('an invoice issued before the name was stored prints the current agency settings', async () => {
        await mountPage()
        await openInvoice()
        const supplier = (q('[data-testid="invoice-supplier"]')!.textContent || '')
        expect(supplier).toContain('Test Transport Pvt Ltd')
        expect(supplier).toContain('12 Ring Road, Pune 411001')
    })

    it('adds a print-only footer for the authorised signatory (Rule 46(q))', async () => {
        h.listInvoices.mockResolvedValue([invoice({ ...PRINTABLE, supplier_legal_name: 'Old Name Roadlines', supplier_address: null })])
        await mountPage()
        await openInvoice()
        const footer = q('[data-testid="invoice-signatory"]') as HTMLElement | null
        expect(footer).not.toBeNull()
        expect(footer!.className).toContain('hidden')
        expect(footer!.className).toContain('print:block')
        expect(footer!.textContent).toContain('For Old Name Roadlines')
        expect(footer!.textContent).toContain('Authorised signatory')
    })

    it('the signatory footer names the current agency for an invoice issued before the name was stored', async () => {
        await mountPage()
        await openInvoice()
        expect(q('[data-testid="invoice-signatory"]')!.textContent).toContain('For Test Transport Pvt Ltd')
    })

    it('keeps internal receipts, receipt totals and the payment form off the printout', async () => {
        h.getInvoiceDetail.mockResolvedValue({
            ...DETAIL,
            billTo: null,
            payments: [{ id: 'p-1', invoice_id: 'i-1', amount_paise: 5000, tds_paise: 0, method: 'upi', reference: 'UTR', received_on: '2026-11-11', created_at: '2026-11-11T00:00:00Z' }],
        })
        await mountPage()
        await openInvoice()
        expect(q('[data-testid="invoice-payments-section"]')!.className).toContain('print:hidden')
        expect(q('[data-testid="invoice-receipt-totals"]')!.className).toContain('print:hidden')
        expect(q('[data-testid="payment-form"]')!.className).toContain('print:hidden')
    })
})

describe('AgencyInvoicesPage accounting export (MONEY-7)', () => {
    // One Tally export only: the dedicated page numbers vouchers by invoice number and books TDS. The invoices page
    // links there instead of building a second, different set of vouchers.
    it('has no second accounting export menu on the invoices page', async () => {
        await mountPage()
        expect(q('[data-testid="invoices-export"]')).toBeNull()
        expect(button(/Export for accounting/)).toBeUndefined()
    })

    it('links to the Tally and Busy export page next to Export CSV', async () => {
        await mountPage()
        const link = q('[data-testid="invoices-tally-link"]') as HTMLAnchorElement | null
        expect(link).not.toBeNull()
        expect(link!.getAttribute('href')).toBe('/agency/tally-export')
        expect(link!.textContent).toContain('Tally and Busy export')
    })
})

describe('AgencyInvoicesPage GST treatment (issue #71)', () => {
    const UNCONFIRMED = { ...GST_CONFIRMED, treatment: 'rcm_5', confirmed: false, confirmedAt: null }

    it('blocks Issue until the treatment is confirmed, while the draft still fills in', async () => {
        h.getGstSettings.mockResolvedValue(UNCONFIRMED)
        await mountPage()
        expect(q('[data-testid="gst-unconfirmed-banner"]')).not.toBeNull()
        await click(button(/New invoice/)!)
        await fillValidForm()
        expect(button(/^Issue invoice/)!.disabled).toBe(true)
        expect(text()).toContain('Confirm your GST treatment before issuing')
        // The draft still totals (reverse charge: no tax on the line).
        expect(q('[data-testid="invoice-preview"]')!.textContent).toContain('₹2,501.25')
        await submit(q('[data-testid="invoice-form"]')!)
        expect(h.issueInvoice).not.toHaveBeenCalled()
    })

    it('confirms the pre-selected treatment from the dialog and then unlocks Issue', async () => {
        h.getGstSettings.mockResolvedValue(UNCONFIRMED)
        h.confirmGstTreatment.mockResolvedValue({
            ok: true,
            confirmed: { treatment: 'rcm_5', sacCode: '9965', confirmedAt: '2026-12-04T10:00:00Z' },
        })
        await mountPage()
        await click(button(/Review GST treatment/)!)
        expect(q('[data-testid="gst-treatment-dialog"]')).not.toBeNull()
        expect((q('input[name="gst-treatment"]:checked') as HTMLInputElement).value).toBe('rcm_5')
        await click(button(/^Confirm GST treatment$/)!)
        expect(h.confirmGstTreatment).toHaveBeenCalledWith({ treatment: 'rcm_5', sacCode: '9965' })
        expect(q('[data-testid="gst-treatment-dialog"]')).toBeNull()
        expect(q('[data-testid="gst-unconfirmed-banner"]')).toBeNull()
        expect(h.toastSuccess).toHaveBeenCalledWith('GST treatment confirmed')
    })

    it('refuses a malformed SAC code before saving and keeps the dialog open', async () => {
        h.getGstSettings.mockResolvedValue(UNCONFIRMED)
        await mountPage()
        await click(button(/Review GST treatment/)!)
        await setValue(q('#gst-sac-code')!, '12')
        await submit(q('[data-testid="gst-treatment-dialog"] form')!)
        expect(h.confirmGstTreatment).not.toHaveBeenCalled()
        expect(q('[data-testid="gst-treatment-dialog"]')).not.toBeNull()
        expect(text()).toContain('The SAC code must be 4 to 8 digits.')
    })

    it('shows the server refusal when Issue arrives unconfirmed and asks for confirmation again', async () => {
        h.issueInvoice.mockResolvedValue({
            ok: false,
            error: 'gst_treatment_not_confirmed',
            message: 'Confirm your GST treatment before issuing an invoice. Nothing was saved. Your entries are still on this screen.',
            problems: [],
        })
        await mountPage()
        await click(button(/New invoice/)!)
        await fillValidForm()
        await submit(q('[data-testid="invoice-form"]')!)
        expect(q('[data-testid="invoice-issue-refused"]')?.textContent).toContain('Nothing was saved')
        expect(q('[data-testid="gst-unconfirmed-banner"]')).not.toBeNull()
        expect(button(/^Issue invoice/)!.disabled).toBe(true)
    })

    it('shows the invoice tax facts: service code, reverse-charge wording, agency GSTIN and consignment note', async () => {
        h.listInvoices.mockResolvedValue([
            invoice({
                reverse_charge: true, gst_rate_pct: 5, subtotal_paise: 100000, total_paise: 100000,
                sac_code: '9965', supplier_gstin: '27ABCDE1234F1Z5', gst_treatment: 'rcm_5', consignment_id: 'g-9',
            }),
        ])
        h.listConsignmentNumbers.mockResolvedValue([{ consignmentId: 'g-9', grNumber: 'GR-0009' }])
        await mountPage()
        await openInvoice()
        const facts = q('[data-testid="invoice-tax-facts"]')!.textContent!
        expect(facts).toContain('Goods Transport Agency services, SAC 9965')
        expect(facts).toContain('27ABCDE1234F1Z5')
        expect(facts).toContain('GR-0009')
        expect(facts).toContain('5% under reverse charge')
        expect(q('[data-testid="invoice-rcm-wording"]')!.textContent).toContain('Notification 13/2017-CT(R)')
        expect(button(/Print invoice/)).toBeDefined()
    })

    it('prints the client GSTIN stored on the invoice at issue, not the client GSTIN edited since (issue #92)', async () => {
        h.listClients.mockResolvedValue([{ ...CLIENT, client_gstin: '07PQRST6789K1Z2' }])
        h.listInvoices.mockResolvedValue([invoice({ recipient_gstin: '07ABCDE1234F1Z5' })])
        await mountPage()
        await openInvoice()
        const gstin = q('[data-testid="invoice-client-gstin"]')!.textContent!
        expect(gstin).toContain('07ABCDE1234F1Z5')
        expect(gstin).not.toContain('07PQRST6789K1Z2')
    })

    it('prints the client current GSTIN for an invoice issued before the GSTIN was stored (issue #92)', async () => {
        h.listInvoices.mockResolvedValue([invoice({ recipient_gstin: null })])
        await mountPage()
        await openInvoice()
        expect(q('[data-testid="invoice-client-gstin"]')!.textContent).toContain('07ABCDE1234F1Z5')
    })

    it('says the client was unregistered at issue, not its current GSTIN, when the snapshot recorded none', async () => {
        h.listClients.mockResolvedValue([{ ...CLIENT, client_gstin: '07PQRST6789K1Z2' }])
        h.listInvoices.mockResolvedValue([invoice({ recipient_gstin: null, recipient_gstin_recorded: true })])
        await mountPage()
        await openInvoice()
        const gstin = q('[data-testid="invoice-client-gstin"]')!.textContent!
        expect(gstin).toContain('Unregistered at issue')
        expect(gstin).not.toContain('07PQRST6789K1Z2')
    })

    it('says no client GSTIN is recorded when neither the invoice nor the client has one', async () => {
        h.listClients.mockResolvedValue([{ ...CLIENT, client_gstin: null }])
        h.listInvoices.mockResolvedValue([invoice({ recipient_gstin: null })])
        await mountPage()
        await openInvoice()
        expect(q('[data-testid="invoice-client-gstin"]')!.textContent).toContain('No GSTIN recorded')
    })

    it('puts no GST on the lines of an unregistered consignee', async () => {
        h.listClients.mockResolvedValue([{ ...CLIENT, client_gstin: null }])
        await mountPage()
        await click(button(/New invoice/)!)
        await fillValidForm()
        expect(text()).toContain('No GST charged on this line')
        const preview = q('[data-testid="invoice-preview"]')!.textContent!
        expect(preview).toContain('₹2,501.25')
        expect(preview).not.toContain('IGST')
    })

    describe('MONEY-2: state codes follow the GSTINs', () => {
        const UNREGISTERED = { id: 'c-9', client_name: 'Walk-in Client', status: 'active', client_gstin: null }

        it('fills and locks the supplier state from the agency GSTIN and the place of supply from the client GSTIN', async () => {
            await mountPage()
            await click(button(/New invoice/)!)
            await setValue(q('#inv-client')!, 'c-1')
            const supplier = q('#inv-supplier') as HTMLInputElement
            const place = q('#inv-place') as HTMLInputElement
            expect(supplier.value).toBe('27')
            expect(supplier.readOnly).toBe(true)
            expect(place.value).toBe('07')
            expect(place.readOnly).toBe(true)
            expect(q('[data-testid="inv-supplier-from-gstin"]')?.textContent).toContain('GSTIN')
            expect(q('[data-testid="inv-place-from-gstin"]')?.textContent).toContain('GSTIN')
        })

        it('issues with the GSTIN states even when nothing was typed', async () => {
            h.issueInvoice.mockResolvedValue({ ok: true, invoiceId: 'i-1', invoiceNumber: 'INV/26-27/000001', replay: false })
            await mountPage()
            await click(button(/New invoice/)!)
            await setValue(q('#inv-client')!, 'c-1')
            await setValue(q('#line-desc-0')!, 'Freight Pune to Delhi')
            await setValue(q('#line-rate-0')!, '1,000')
            expect(q('[data-testid="invoice-preview"]')!.textContent).toContain('IGST 18%')
            await click(button(/^Issue invoice/)!)
            expect(h.issueInvoice).toHaveBeenCalledTimes(1)
            const arg = h.issueInvoice.mock.calls[0][0]
            expect(arg.supplierState).toBe('27')
            expect(arg.placeOfSupplyState).toBe('07')
        })

        it('keeps the place of supply typed for an unregistered client and checks its format', async () => {
            h.listClients.mockResolvedValue([CLIENT, UNREGISTERED])
            await mountPage()
            await click(button(/New invoice/)!)
            await setValue(q('#inv-client')!, 'c-9')
            await setValue(q('#line-desc-0')!, 'Freight Pune to Delhi')
            await setValue(q('#line-rate-0')!, '1,000')
            const place = q('#inv-place') as HTMLInputElement
            expect(place.readOnly).toBe(false)
            await setValue(place, '99')
            expect(button(/^Issue invoice/)!.disabled).toBe(true)
            expect(text()).toContain('state codes (01 to 38)')
            await setValue(place, '29')
            expect(button(/^Issue invoice/)!.disabled).toBe(false)
        })

        it('keeps the supplier state typed when the agency has no GSTIN', async () => {
            h.getGstSettings.mockResolvedValue({ ...GST_CONFIRMED, gstin: null, treatment: 'rcm_5' })
            await mountPage()
            await click(button(/New invoice/)!)
            await setValue(q('#inv-client')!, 'c-1')
            const supplier = q('#inv-supplier') as HTMLInputElement
            expect(supplier.readOnly).toBe(false)
            expect(supplier.value).toBe('')
        })

        it('shows the server refusal for a state that differs from the GSTIN', async () => {
            h.issueInvoice.mockResolvedValue({ ok: false, error: 'place_of_supply_mismatch', message: 'The place of supply must be 07, the state in the client GSTIN.', problems: [] })
            await mountPage()
            await fillValidForm()
            await click(button(/^Issue invoice/)!)
            expect(text()).toContain('the state in the client GSTIN')
        })
    })
})

describe('AgencyInvoicesPage reverse a receipt (MONEY-4)', () => {
    const PAID = { id: 'p-1', invoice_id: 'i-1', amount_paise: 50000, tds_paise: 0, method: 'upi', reference: 'UTR9', received_on: '2026-11-11', created_at: '2026-11-11T00:00:00Z', reverses_payment_id: null, reversal_reason: null }

    it('reverses a receipt with a reason, sends the invoice version and refetches', async () => {
        h.listInvoices.mockResolvedValue([invoice({ status: 'partly_paid', paid_paise: 50000, version: 2 })])
        h.getInvoiceDetail.mockResolvedValue({ ...DETAIL, payments: [PAID] })
        h.reversePayment.mockResolvedValue({ ok: true, paidPaise: 0, status: 'issued', version: 3, replay: false })
        await mountPage()
        await openInvoice()
        const before = h.getInvoiceDetail.mock.calls.length
        await click(button(/Reverse payment of ₹500.00/)!)
        await click(button(/Confirm reverse/)!)
        expect(h.reversePayment).not.toHaveBeenCalled()
        await setValue(q('#reverse-reason-p-1')!, 'Entered twice')
        await click(button(/Confirm reverse/)!)
        expect(h.reversePayment).toHaveBeenCalledWith({ paymentId: 'p-1', expectedVersion: 2, reason: 'Entered twice', idempotencyKey: expect.any(String) })
        expect(h.toastSuccess).toHaveBeenCalledWith('Payment reversed')
        expect(h.getInvoiceDetail.mock.calls.length).toBe(before + 1)
    })

    it('shows a refusal in place', async () => {
        h.listInvoices.mockResolvedValue([invoice({ status: 'partly_paid', paid_paise: 50000 })])
        h.getInvoiceDetail.mockResolvedValue({ ...DETAIL, payments: [PAID] })
        h.reversePayment.mockResolvedValue({ ok: false, error: 'already_reversed', message: 'This payment is already reversed.' })
        await mountPage()
        await openInvoice()
        await click(button(/Reverse payment of ₹500.00/)!)
        await setValue(q('#reverse-reason-p-1')!, 'Wrong')
        await click(button(/Confirm reverse/)!)
        expect(q('[data-testid="invoice-payments"] [role="alert"]')?.textContent).toContain('already reversed')
    })

    it('a version_conflict refusal stays on screen: the detail is not reloaded underneath the open control', async () => {
        h.listInvoices.mockResolvedValue([invoice({ status: 'partly_paid', paid_paise: 50000 })])
        h.getInvoiceDetail.mockResolvedValue({ ...DETAIL, payments: [PAID] })
        h.reversePayment.mockResolvedValue({ ok: false, error: 'version_conflict', message: 'This invoice changed since you opened it. Reload to continue.' })
        await mountPage()
        await openInvoice()
        // Any reload of the detail from here on is slow, as on a real network.
        let release: () => void = () => {}
        h.getInvoiceDetail.mockImplementation(
            () => new Promise((resolve) => { release = () => resolve({ ...DETAIL, payments: [PAID] }) }),
        )
        const detailCalls = h.getInvoiceDetail.mock.calls.length
        const listCalls = h.listInvoices.mock.calls.length
        await click(button(/Reverse payment of ₹500.00/)!)
        await setValue(q('#reverse-reason-p-1')!, 'Wrong')
        await click(button(/Confirm reverse/)!)
        await act(async () => {
            release()
            await new Promise((r) => setTimeout(r, 0))
        })
        expect(q('[data-testid="invoice-payments"] [role="alert"]')?.textContent).toContain('changed since you opened it')
        expect(h.getInvoiceDetail.mock.calls.length).toBe(detailCalls)
        expect(h.listInvoices.mock.calls.length).toBe(listCalls)
        expect(h.toastSuccess).not.toHaveBeenCalled()
    })

    it('marks a reversed receipt and its reversal row, and offers Reverse on neither', async () => {
        const CONTRA = { ...PAID, id: 'p-2', amount_paise: -50000, reverses_payment_id: 'p-1', reversal_reason: 'Entered twice', created_at: '2026-11-12T00:00:00Z' }
        h.getInvoiceDetail.mockResolvedValue({ ...DETAIL, payments: [PAID, CONTRA] })
        await mountPage()
        await openInvoice()
        const list = q('[data-testid="invoice-payments"]')?.textContent ?? ''
        expect(list).toContain('Reversed')
        expect(list).toContain('Reversal: Entered twice')
        expect(list).toContain('-₹500.00')
        expect(button(/^Reverse$/)).toBeUndefined()
    })

    it('offers no Reverse on a cancelled invoice', async () => {
        h.listInvoices.mockResolvedValue([invoice({ status: 'cancelled' })])
        h.getInvoiceDetail.mockResolvedValue({ ...DETAIL, payments: [PAID] })
        await mountPage()
        await openInvoice()
        expect(button(/^Reverse$/)).toBeUndefined()
    })
})

describe('AgencyInvoicesPage COD on a to-pay GR (MONEY-14)', () => {
    const COLLECTIONS = [
        { id: 'k-1', amount_paise: 50000, mode: 'cash', collected_on: '2026-11-12', deposit_id: 'd-1' },
        { id: 'k-2', amount_paise: 20000, mode: 'cash', collected_on: '2026-11-13', deposit_id: null },
    ]
    beforeEach(() => {
        h.listInvoices.mockResolvedValue([invoice({ consignment_id: 'g-9' })])
        h.listConsignmentNumbers.mockResolvedValue([{ consignmentId: 'g-9', grNumber: 'GR-0009' }])
    })

    it('shows the cash collected on delivery against the invoice GR, and fills the payment form from it', async () => {
        h.listCodCollections.mockResolvedValue(COLLECTIONS)
        await mountPage()
        await openInvoice()
        expect(h.listCodCollections).toHaveBeenCalledWith('g-9')
        const cod = q('[data-testid="invoice-cod"]')!.textContent!
        expect(cod).toContain('₹700.00')
        expect(cod).toContain('GR-0009')
        expect(cod).toContain('2 receipts')
        expect(cod).toContain('₹500.00 handed over')
        await click(button(/^Fill payment from COD/)!)
        expect((q('#pay-amount') as HTMLInputElement).value).toBe('700.00')
        expect((q('#pay-method') as HTMLSelectElement).value).toBe('cash')
        expect((q('#pay-reference') as HTMLInputElement).value).toBe('COD GR-0009')
        expect((q('#pay-date') as HTMLInputElement).value).toBe('2026-11-13')
    })

    it('never fills more than the invoice still owes', async () => {
        h.listInvoices.mockResolvedValue([invoice({ consignment_id: 'g-9', total_paise: 118000, paid_paise: 118000 - 30000, status: 'partly_paid' })])
        h.listCodCollections.mockResolvedValue(COLLECTIONS)
        await mountPage()
        await openInvoice()
        await click(button(/^Fill payment from COD/)!)
        expect((q('#pay-amount') as HTMLInputElement).value).toBe('300.00')
    })

    it('says the COD is already recorded and offers no fill when a live payment carries its reference', async () => {
        h.listCodCollections.mockResolvedValue(COLLECTIONS)
        h.getInvoiceDetail.mockResolvedValue({
            ...DETAIL,
            payments: [{ id: 'p-1', invoice_id: 'i-1', amount_paise: 70000, tds_paise: 0, method: 'cash', reference: 'COD GR-0009', received_on: '2026-11-13', created_at: '2026-11-13T00:00:00Z', reverses_payment_id: null, reversal_reason: null }],
        })
        await mountPage()
        await openInvoice()
        expect(q('[data-testid="invoice-cod"]')!.textContent).toContain('Recorded as a payment')
        expect(button(/^Fill payment from COD/)).toBeUndefined()
    })

    it('shows nothing for a GR with no COD receipts, and reads nothing for a free-form invoice', async () => {
        await mountPage()
        await openInvoice()
        expect(q('[data-testid="invoice-cod"]')).toBeNull()
        await act(async () => root!.unmount())
        root = null
        container?.remove()
        h.listCodCollections.mockClear()
        h.listInvoices.mockResolvedValue([invoice()])
        await mountPage()
        await openInvoice()
        expect(h.listCodCollections).not.toHaveBeenCalled()
        expect(q('[data-testid="invoice-cod"]')).toBeNull()
    })

    it('keeps a slow COD read for the previous invoice off the invoice now open (review P1)', async () => {
        h.listInvoices.mockResolvedValue([
            invoice({ consignment_id: 'g-9' }),
            invoice({ id: 'i-2', invoice_number: 'INV/26-27/000002', consignment_id: 'g-8' }),
        ])
        h.listConsignmentNumbers.mockResolvedValue([
            { consignmentId: 'g-9', grNumber: 'GR-0009' },
            { consignmentId: 'g-8', grNumber: 'GR-0008' },
        ])
        let releaseA: (rows: unknown) => void = () => {}
        h.listCodCollections.mockImplementation((consignmentId: string) =>
            consignmentId === 'g-9'
                ? new Promise((resolve) => { releaseA = resolve })
                : Promise.resolve([{ id: 'k-8', amount_paise: 25000, mode: 'upi', collected_on: '2026-11-20', deposit_id: null }]),
        )
        await mountPage()
        await click(button(/^Open invoice INV\/26-27\/000001$/)!)
        await click(button(/^Open invoice INV\/26-27\/000002$/)!)
        expect(q('[data-testid="invoice-cod"]')!.textContent).toContain('GR-0008')
        await act(async () => {
            releaseA(COLLECTIONS)
            await new Promise((r) => setTimeout(r, 0))
        })
        const cod = q('[data-testid="invoice-cod"]')!.textContent!
        expect(cod).toContain('₹250.00')
        expect(cod).not.toContain('₹700.00')
        await click(button(/^Fill payment from COD/)!)
        expect((q('#pay-amount') as HTMLInputElement).value).toBe('250.00')
        expect((q('#pay-method') as HTMLSelectElement).value).toBe('upi')
        expect((q('#pay-reference') as HTMLInputElement).value).toBe('COD GR-0008')
    })

    const payment = (over: Record<string, unknown>) => ({
        id: 'p-1', invoice_id: 'i-1', amount_paise: 40000, tds_paise: 0, method: 'cash', reference: 'COD GR-0009',
        received_on: '2026-11-12', created_at: '2026-11-12T00:00:00Z', reverses_payment_id: null, reversal_reason: null, ...over,
    })
    const INSTALMENTS = [
        { id: 'k-1', amount_paise: 40000, mode: 'cash', collected_on: '2026-11-12', deposit_id: null },
        { id: 'k-2', amount_paise: 60000, mode: 'cash', collected_on: '2026-11-15', deposit_id: null },
    ]

    it('offers the COD not yet recorded when more is collected after a first COD payment (review P2)', async () => {
        h.listInvoices.mockResolvedValue([invoice({ consignment_id: 'g-9', paid_paise: 40000, status: 'partly_paid' })])
        h.listCodCollections.mockResolvedValue(INSTALMENTS)
        h.getInvoiceDetail.mockResolvedValue({ ...DETAIL, payments: [payment({})] })
        await mountPage()
        await openInvoice()
        const cod = q('[data-testid="invoice-cod"]')!.textContent!
        expect(cod).toContain('₹1,000.00 was collected')
        expect(cod).toContain('₹600.00 is not recorded')
        expect(cod).not.toContain('Recorded as a payment on this invoice.')
        await click(button(/^Fill payment from COD/)!)
        expect((q('#pay-amount') as HTMLInputElement).value).toBe('600.00')
        expect((q('#pay-reference') as HTMLInputElement).value).toBe('COD GR-0009')
        expect((q('#pay-date') as HTMLInputElement).value).toBe('2026-11-15')
    })

    it('caps the unrecorded COD at what the invoice still owes', async () => {
        h.listInvoices.mockResolvedValue([invoice({ consignment_id: 'g-9', paid_paise: 118000 - 25000, status: 'partly_paid' })])
        h.listCodCollections.mockResolvedValue(INSTALMENTS)
        h.getInvoiceDetail.mockResolvedValue({ ...DETAIL, payments: [payment({})] })
        await mountPage()
        await openInvoice()
        await click(button(/^Fill payment from COD/)!)
        expect((q('#pay-amount') as HTMLInputElement).value).toBe('250.00')
    })

    it('counts a reversed COD payment as not recorded', async () => {
        h.listInvoices.mockResolvedValue([invoice({ consignment_id: 'g-9' })])
        h.listCodCollections.mockResolvedValue(INSTALMENTS)
        h.getInvoiceDetail.mockResolvedValue({
            ...DETAIL,
            payments: [
                payment({}),
                payment({ id: 'p-2', amount_paise: -40000, reverses_payment_id: 'p-1', reversal_reason: 'Typed twice', created_at: '2026-11-13T00:00:00Z' }),
            ],
        })
        await mountPage()
        await openInvoice()
        await click(button(/^Fill payment from COD/)!)
        expect((q('#pay-amount') as HTMLInputElement).value).toBe('1000.00')
    })

    it('hides the fill once COD payments cover every collection', async () => {
        h.listInvoices.mockResolvedValue([invoice({ consignment_id: 'g-9', paid_paise: 100000, status: 'partly_paid' })])
        h.listCodCollections.mockResolvedValue(INSTALMENTS)
        h.getInvoiceDetail.mockResolvedValue({ ...DETAIL, payments: [payment({}), payment({ id: 'p-3', amount_paise: 60000, received_on: '2026-11-15' })] })
        await mountPage()
        await openInvoice()
        expect(q('[data-testid="invoice-cod"]')!.textContent).toContain('Recorded as a payment on this invoice.')
        expect(button(/^Fill payment from COD/)).toBeUndefined()
    })

    it('keeps the invoice usable when the COD read fails', async () => {
        h.listCodCollections.mockRejectedValue(new UserFacingError('Failed to load COD collections'))
        await mountPage()
        await openInvoice()
        expect(q('[data-testid="invoice-detail"]')).not.toBeNull()
        expect(q('[data-testid="invoice-cod"]')).toBeNull()
        expect(q('[data-testid="payment-form"]')).not.toBeNull()
    })
})
