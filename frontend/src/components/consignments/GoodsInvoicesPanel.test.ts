import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// #70: goods invoices and e-way bills on an LR — view, edit, local checks with the bad box
// focused, save against the revision, conflict and lock handling.

const h = vi.hoisted(() => ({
    setGoodsInvoices: vi.fn(),
    readGoodsInvoices: vi.fn(),
    toastSuccess: vi.fn(),
    toastError: vi.fn(),
}))

vi.mock('react-hot-toast', () => ({ default: { success: h.toastSuccess, error: h.toastError } }))
vi.mock('../../utils/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('../../services/agencyConsignmentsApi', () => ({
    agencyConsignmentsApi: { setGoodsInvoices: h.setGoodsInvoices, readGoodsInvoices: h.readGoodsInvoices },
}))
vi.mock('../../lib/indiaDate', () => ({ indiaCalendarDate: () => '2026-12-03' }))

import GoodsInvoicesPanel, { type GoodsInvoicesPanelProps } from './GoodsInvoicesPanel'
import { UserFacingError } from '../../utils/userFacingError'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const INV = { invoiceNumber: 'INV-1', invoiceDate: '2026-11-30', invoiceValue: 62500.5, ewayBillNumber: '123456789012', packages: 12 }
const BIG_NO_EWB = { invoiceNumber: 'INV-2', invoiceDate: null, invoiceValue: 80000, ewayBillNumber: null, packages: null }

let root: Root | null = null
let container: HTMLElement | null = null
let onChanged: ReturnType<typeof vi.fn>

async function mount(over: Partial<GoodsInvoicesPanelProps> = {}) {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    const props: GoodsInvoicesPanelProps = {
        consignmentId: 'c-1', grNumber: 'AGY/2026-27/000001', status: 'in_transit', revision: 2, invoices: [], onChanged, ...over,
    }
    lastProps = props
    // The editor opens from its own read, at revision 7, not from the list's revision 2.
    if (!h.readGoodsInvoices.getMockImplementation()) {
        h.readGoodsInvoices.mockResolvedValue({ ok: true, revision: 7, status: props.status, invoices: props.invoices })
    }
    await act(async () => {
        root!.render(createElement(GoodsInvoicesPanel, props))
    })
}

let lastProps: GoodsInvoicesPanelProps

async function rerender(over: Partial<GoodsInvoicesPanelProps>) {
    lastProps = { ...lastProps, ...over }
    await act(async () => {
        root!.render(createElement(GoodsInvoicesPanel, lastProps))
    })
}

const text = () => container!.textContent || ''
const button = (re: RegExp) =>
    Array.from(container!.querySelectorAll('button')).find((b) => re.test(b.textContent || '') || re.test(b.getAttribute('aria-label') || '')) as
        | HTMLButtonElement
        | undefined
const input = (index: number, key: string) => container!.querySelector(`#goods-c-1-${index}-${key}`) as HTMLInputElement

async function click(b: HTMLButtonElement) {
    await act(async () => {
        b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        await new Promise((r) => setTimeout(r, 0))
    })
}

async function type(el: HTMLInputElement, value: string) {
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(el, value)
        el.dispatchEvent(new Event('input', { bubbles: true }))
    })
}

beforeEach(() => {
    vi.resetAllMocks()
    onChanged = vi.fn().mockResolvedValue(undefined)
})

afterEach(async () => {
    if (root) await act(async () => root!.unmount())
    root = null
    container?.remove()
    container = null
})

describe('GoodsInvoicesPanel', () => {
    it('shows each invoice with the total, the e-way bill in groups and a warning for big goods without one', async () => {
        await mount({ invoices: [INV, BIG_NO_EWB] })
        expect(container!.querySelector('[data-testid="goods-summary-c-1"]')?.textContent).toBe('2 invoices · ₹1,42,500.50 · 12 packages')
        expect(text()).toContain('30 Nov 2026')
        expect(text()).toContain('E-way bill 1234 5678 9012')
        expect(text()).toContain('No e-way bill. Goods worth more than ₹50,000 usually need one.')
        expect(button(/Edit invoices for AGY/)).toBeDefined()
    })

    it('says loading, or that invoices could not be loaded, and offers no edit then', async () => {
        await mount({ revision: undefined })
        expect(text()).toContain('Loading invoices')
        expect(button(/invoices for/)).toBeUndefined()
        await act(async () => root!.unmount())
        container!.remove()
        await mount({ revision: null })
        expect(text()).toContain('Invoices could not be loaded')
        expect(button(/invoices for/)).toBeUndefined()
    })

    it('locks the list once delivered', async () => {
        await mount({ status: 'delivered', invoices: [INV] })
        expect(button(/invoices for/)).toBeUndefined()
        expect(text()).toContain('Invoices are locked once the consignment is delivered.')
    })

    it('adds an invoice and saves the checked list against the revision', async () => {
        h.setGoodsInvoices.mockResolvedValue({ ok: true, revision: 3, invoices: [INV] })
        await mount()
        await click(button(/Add invoices for/)!)
        expect(document.activeElement).toBe(input(0, 'invoiceNumber'))
        await type(input(0, 'invoiceNumber'), 'INV-1')
        await type(input(0, 'invoiceDate'), '2026-11-30')
        await type(input(0, 'invoiceValue'), '62,500.50')
        await type(input(0, 'packages'), '12')
        await type(input(0, 'ewayBillNumber'), '1234 5678 9012')
        await click(button(/^Save invoices/)!)
        expect(h.setGoodsInvoices).toHaveBeenCalledWith({ consignmentId: 'c-1', invoices: [INV], expectedRevision: 7 })
        expect(h.toastSuccess).toHaveBeenCalledWith('Invoices saved')
        expect(onChanged).toHaveBeenCalledTimes(1)
        expect(input(0, 'invoiceNumber')).toBeNull()
    })

    it('stops a bad row before sending and focuses the wrong box', async () => {
        await mount({ invoices: [INV] })
        await click(button(/Edit invoices/)!)
        await click(button(/Add invoice$/)!)
        await type(input(1, 'invoiceNumber'), 'INV-2')
        await type(input(1, 'invoiceValue'), '100')
        await type(input(1, 'ewayBillNumber'), '12345')
        await click(button(/^Save invoices/)!)
        expect(h.setGoodsInvoices).not.toHaveBeenCalled()
        expect(container!.querySelector('[role="alert"]')?.textContent).toBe('Invoice 2: an e-way bill number has 12 digits.')
        expect(document.activeElement).toBe(input(1, 'ewayBillNumber'))
        expect(input(1, 'ewayBillNumber').getAttribute('aria-invalid')).toBe('true')
    })

    it('removing every row and saving clears the list', async () => {
        h.setGoodsInvoices.mockResolvedValue({ ok: true, revision: 3, invoices: [] })
        await mount({ invoices: [INV] })
        await click(button(/Edit invoices/)!)
        await click(button(/Remove invoice 1/)!)
        expect(text()).toContain('Saving will clear the list')
        await click(button(/^Save invoices/)!)
        expect(h.setGoodsInvoices).toHaveBeenCalledWith({ consignmentId: 'c-1', invoices: [], expectedRevision: 7 })
        expect(h.toastSuccess).toHaveBeenCalledWith('Invoices removed')
    })

    it('on a conflict closes the editor, reloads and says why', async () => {
        h.setGoodsInvoices.mockResolvedValue({ ok: false, error: 'version_conflict', message: 'x', currentRevision: 4 })
        await mount({ invoices: [INV] })
        await click(button(/Edit invoices/)!)
        await click(button(/^Save invoices/)!)
        expect(onChanged).toHaveBeenCalledTimes(1)
        expect(container!.querySelector('[role="alert"]')?.textContent).toContain('Someone else changed these invoices')
        expect(input(0, 'invoiceNumber')).toBeNull()
    })

    it('keeps the editor open with the server message for other refusals and errors', async () => {
        h.setGoodsInvoices.mockResolvedValueOnce({ ok: false, error: 'forbidden_scope', message: 'Your role does not allow this action.' })
        await mount({ invoices: [INV] })
        await click(button(/Edit invoices/)!)
        await click(button(/^Save invoices/)!)
        expect(container!.querySelector('[role="alert"]')?.textContent).toBe('Your role does not allow this action.')
        expect(input(0, 'invoiceNumber')).not.toBeNull()
        h.setGoodsInvoices.mockRejectedValueOnce(new UserFacingError('Agency approval is required.'))
        await click(button(/^Save invoices/)!)
        expect(container!.querySelector('[role="alert"]')?.textContent).toBe('Agency approval is required.')
        expect(onChanged).not.toHaveBeenCalled()
    })

    it('cancel discards changes and returns focus to the edit button', async () => {
        await mount({ invoices: [INV] })
        await click(button(/Edit invoices/)!)
        await type(input(0, 'invoiceNumber'), 'CHANGED')
        await click(button(/^Cancel/)!)
        expect(text()).toContain('INV-1')
        expect(text()).not.toContain('CHANGED')
        expect(document.activeElement).toBe(button(/Edit invoices/))
    })

    it('saves against the revision it opened at, even if the list reloads underneath', async () => {
        h.setGoodsInvoices.mockResolvedValue({ ok: true, revision: 8, invoices: [INV] })
        await mount({ invoices: [INV] })
        await click(button(/Edit invoices/)!)
        expect(h.readGoodsInvoices).toHaveBeenCalledWith('c-1')
        await rerender({ revision: 9, invoices: [BIG_NO_EWB] })
        expect(input(0, 'invoiceNumber').value).toBe('INV-1')
        await click(button(/^Save invoices/)!)
        expect(h.setGoodsInvoices).toHaveBeenCalledWith({ consignmentId: 'c-1', invoices: [INV], expectedRevision: 7 })
    })

    it('opens with what the database holds now, not the possibly older list', async () => {
        h.readGoodsInvoices.mockResolvedValue({ ok: true, revision: 7, status: 'in_transit', invoices: [INV, BIG_NO_EWB] })
        await mount({ invoices: [INV] })
        await click(button(/Edit invoices/)!)
        expect(input(1, 'invoiceNumber').value).toBe('INV-2')
    })

    it('does not open the editor when the read is refused, fails or finds the LR delivered', async () => {
        h.readGoodsInvoices.mockResolvedValueOnce({ ok: false, error: 'not_found', message: 'This consignment could not be found. Reload to continue.' })
        await mount({ invoices: [INV] })
        await click(button(/Edit invoices/)!)
        expect(container!.querySelector('[role="alert"]')?.textContent).toBe('This consignment could not be found. Reload to continue.')
        expect(input(0, 'invoiceNumber')).toBeNull()
        h.readGoodsInvoices.mockRejectedValueOnce(new UserFacingError('Failed to load invoices'))
        await click(button(/Edit invoices/)!)
        expect(container!.querySelector('[role="alert"]')?.textContent).toBe('Failed to load invoices')
        h.readGoodsInvoices.mockResolvedValueOnce({ ok: true, revision: 7, status: 'delivered', invoices: [INV] })
        await click(button(/Edit invoices/)!)
        expect(container!.querySelector('[role="alert"]')?.textContent).toBe('Invoices are locked once the consignment is delivered.')
        expect(onChanged).toHaveBeenCalledTimes(1)
        expect(input(0, 'invoiceNumber')).toBeNull()
    })
})

describe('GoodsInvoicesPanel e-way bill validity (#138)', () => {
    const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString()

    it('warns on the road when an e-way bill expires within 12 hours, with the Part B reminder', async () => {
        await mount({ invoices: [{ ...INV, ewayValidUntil: inHours(5) }] })
        const warning = container!.querySelector('[data-testid="eway-expiry-warning-c-1"]')
        expect(warning?.getAttribute('role')).toBe('alert')
        expect(warning?.textContent).toContain('E-way bill 1234 5678 9012 expires on')
        expect(container!.querySelector('[data-testid="eway-part-b-hint-c-1"]')?.textContent).toContain('Part B')
        expect(container!.querySelector('[data-testid="eway-valid-until-123456789012"]')?.textContent).toContain('valid until')
    })

    it('says expired when the time has passed on the road', async () => {
        await mount({ invoices: [{ ...INV, ewayValidUntil: inHours(-1) }] })
        expect(container!.querySelector('[data-testid="eway-expiry-warning-c-1"]')?.textContent).toContain('expired on')
        expect(container!.querySelector('[data-testid="eway-valid-until-123456789012"]')?.className).toContain('text-red-800')
    })

    it('shows the validity but no warning before pickup or when it is far off', async () => {
        await mount({ status: 'created', invoices: [{ ...INV, ewayValidUntil: inHours(2) }] })
        expect(container!.querySelector('[data-testid="eway-expiry-warning-c-1"]')).toBeNull()
        expect(container!.querySelector('[data-testid="eway-part-b-hint-c-1"]')).toBeNull()
        expect(text()).toContain('valid until')
        await rerender({ status: 'in_transit', invoices: [{ ...INV, ewayValidUntil: inHours(30) }] })
        expect(container!.querySelector('[data-testid="eway-expiry-warning-c-1"]')).toBeNull()
    })

    it('saves the valid-until typed in India time', async () => {
        h.setGoodsInvoices.mockResolvedValue({ ok: true, revision: 3, invoices: [INV] })
        await mount()
        await click(button(/Add invoices for/)!)
        await type(input(0, 'invoiceNumber'), 'INV-1')
        await type(input(0, 'invoiceDate'), '2026-11-30')
        await type(input(0, 'invoiceValue'), '62,500.50')
        await type(input(0, 'packages'), '12')
        await type(input(0, 'ewayBillNumber'), '1234 5678 9012')
        expect(input(0, 'ewayValidUntil').type).toBe('datetime-local')
        await type(input(0, 'ewayValidUntil'), '2026-12-13T23:59')
        await click(button(/^Save invoices/)!)
        expect(h.setGoodsInvoices).toHaveBeenCalledWith({
            consignmentId: 'c-1',
            invoices: [{ ...INV, ewayValidUntil: '2026-12-13T23:59:00+05:30' }],
            expectedRevision: 7,
        })
    })

    it('refuses a valid-until without an e-way bill number and focuses it', async () => {
        await mount()
        await click(button(/Add invoices for/)!)
        await type(input(0, 'invoiceNumber'), 'INV-1')
        await type(input(0, 'invoiceValue'), '100')
        await type(input(0, 'ewayValidUntil'), '2026-12-13T23:59')
        await click(button(/^Save invoices/)!)
        expect(h.setGoodsInvoices).not.toHaveBeenCalled()
        expect(document.activeElement).toBe(input(0, 'ewayValidUntil'))
    })
})
