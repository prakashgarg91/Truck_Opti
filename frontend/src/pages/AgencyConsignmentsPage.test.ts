import { act } from 'react'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// TO-146 Consignments: loading / empty / denied / error states, orders awaiting
// a GR, create with one idempotency key per intent, next legal event buttons,
// typed refusals, event history, QR payload and the single refetch.

const h = vi.hoisted(() => ({
    listOrders: vi.fn(),
    listConsignments: vi.fn(),
    listEvents: vi.fn(),
    listOrderRoutes: vi.fn(),
    createConsignment: vi.fn(),
    recordEvent: vi.fn(),
    getQrToken: vi.fn(),
    getTrackingLinkToken: vi.fn(),
    listGoodsInvoices: vi.fn(),
    setGoodsInvoices: vi.fn(),
    recordDelivery: vi.fn(),
    getDeliveryProof: vi.fn(),
    downloadProofPdf: vi.fn(),
    getGrPrint: vi.fn(),
    setConsignee: vi.fn(),
    downloadGrPdf: vi.fn(),
    trackingLinkUrl: vi.fn((token: string) => `https://app.example/t/${token}`),
    toastError: vi.fn(),
    toastSuccess: vi.fn(),
}))

vi.mock('react-hot-toast', () => ({ default: { error: h.toastError, success: h.toastSuccess } }))
vi.mock('../utils/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('../services/agencyConsignmentsApi', () => ({
    agencyConsignmentsApi: {
        listOrders: h.listOrders,
        listConsignments: h.listConsignments,
        listEvents: h.listEvents,
        listOrderRoutes: h.listOrderRoutes,
        createConsignment: h.createConsignment,
        recordEvent: h.recordEvent,
        getQrToken: h.getQrToken,
        getTrackingLinkToken: h.getTrackingLinkToken,
        listGoodsInvoices: h.listGoodsInvoices,
        setGoodsInvoices: h.setGoodsInvoices,
        recordDelivery: h.recordDelivery,
        getDeliveryProof: h.getDeliveryProof,
        getGrPrint: h.getGrPrint,
    },
    trackingLinkUrl: h.trackingLinkUrl,
    setConsignee: h.setConsignee,
}))

vi.mock('../lib/deliveryProof', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/deliveryProof')>()),
    downloadProofPdf: h.downloadProofPdf,
}))

vi.mock('../lib/grPrint', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/grPrint')>()),
    downloadGrPdf: h.downloadGrPdf,
}))

import AgencyConsignmentsPage from './AgencyConsignmentsPage'
import { UserFacingError } from '../utils/userFacingError'
import { withGate, gateFor, sbError, SB002_ERROR } from '../components/billing/testGate'
import type { BillingGate } from '../components/billing/BillingGate'
import { MemoryRouter } from 'react-router-dom'

const order = (id: string, ref: string, status = 'draft') => ({
    id, agreement_id: 'ag-1', client_order_ref: ref, status, version: 1, created_at: '2026-11-10T00:00:00Z',
})
const consignment = (id: string, orderId: string, status: string, version = 1) => ({
    id, order_id: orderId, gr_number: `AGY/2026-27/00000${id.slice(-1)}`, status, version,
    created_at: '2026-11-10T00:00:00Z', updated_at: '2026-11-11T00:00:00Z',
})

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

async function type(input: HTMLInputElement | HTMLSelectElement, value: string) {
    await act(async () => {
        const proto = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
        Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(input, value)
        input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
    })
}

let root: Root | null = null
let container: HTMLElement | null = null

async function mountPage(gate?: BillingGate): Promise<HTMLElement> {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(
            createElement(
                MemoryRouter,
                null,
                gate ? withGate(createElement(AgencyConsignmentsPage), gate) : createElement(AgencyConsignmentsPage)
            )
        )
        await new Promise((r) => setTimeout(r, 0))
    })
    return container
}

beforeEach(() => {
    vi.clearAllMocks()
    h.listOrders.mockResolvedValue([order('o-1', 'SO-1'), order('o-2', 'SO-2', 'planned'), order('o-3', 'SO-3', 'cancelled')])
    h.listConsignments.mockResolvedValue([])
    h.listEvents.mockResolvedValue([])
    h.listOrderRoutes.mockResolvedValue([])
    h.listGoodsInvoices.mockResolvedValue({ revisions: new Map(), invoices: new Map() })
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
    Array.from((container as HTMLElement).querySelectorAll('button')).find(
        (b) => re.test(b.textContent || '') || re.test(b.getAttribute('aria-label') || '')
    ) as HTMLButtonElement | undefined

async function click(b: HTMLButtonElement) {
    await act(async () => {
        b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        await new Promise((r) => setTimeout(r, 0))
    })
}

describe('AgencyConsignmentsPage', () => {
    it('shows a busy loading state before data arrives', async () => {
        h.listOrders.mockReturnValue(new Promise(() => {}))
        await mountPage()
        expect(q('[data-testid="consignments-loading"]')?.getAttribute('aria-busy')).toBe('true')
    })

    it('shows the denied state for a scope refusal', async () => {
        h.listOrders.mockRejectedValue(new UserFacingError('Your access scope does not allow this action.'))
        await mountPage()
        expect(q('[data-testid="consignments-denied"]')).not.toBeNull()
    })

    it('shows an error alert with a single-refetch Retry', async () => {
        h.listOrders.mockRejectedValueOnce(new UserFacingError('Failed to load orders'))
        await mountPage()
        expect(q('[role="alert"]')?.textContent).toContain('Failed to load orders')
        await click(button(/^Retry/)!)
        expect(h.listOrders).toHaveBeenCalledTimes(2)
        expect(q('[role="alert"]')).toBeNull()
    })

    it('shows empty states for no orders and no consignments', async () => {
        h.listOrders.mockResolvedValue([])
        await mountPage()
        expect(q('[data-testid="consignments-no-orders"]')).not.toBeNull()
        expect(q('[data-testid="consignments-empty"]')).not.toBeNull()
    })

    it('lists only draft or planned orders without a GR', async () => {
        h.listConsignments.mockResolvedValue([consignment('c-1', 'o-2', 'created')])
        await mountPage()
        expect(q('[data-testid="consignments-order-o-1"]')).not.toBeNull()
        expect(q('[data-testid="consignments-order-o-2"]')).toBeNull()
        expect(q('[data-testid="consignments-order-o-3"]')).toBeNull()
    })

    it('creates a GR with one key, refetches once and reuses the key after a failure', async () => {
        h.createConsignment
            .mockRejectedValueOnce(new UserFacingError('Failed to create GR'))
            .mockResolvedValueOnce({ ok: true, replay: false, consignmentId: 'c-1', grNumber: 'AGY/2026-27/000001', status: 'created', version: 1 })
        await mountPage()
        await click(button(/Create consignment note for SO-1/)!)
        expect(h.toastError).toHaveBeenCalledWith('Failed to create GR')
        expect(h.listOrders).toHaveBeenCalledTimes(1)

        await click(button(/Create consignment note for SO-1/)!)
        expect(h.createConsignment.mock.calls[1][1]).toBe(h.createConsignment.mock.calls[0][1])
        expect(h.createConsignment.mock.calls[0][0]).toBe('o-1')
        expect(h.toastSuccess).toHaveBeenCalledWith('Consignment note AGY/2026-27/000001 created')
        expect(h.listOrders).toHaveBeenCalledTimes(2)
        expect(h.listConsignments).toHaveBeenCalledTimes(2)
    })

    it('falls back to a consignment note message when the create error is not user-facing', async () => {
        h.createConsignment.mockRejectedValueOnce(new Error('socket hang up'))
        await mountPage()
        await click(button(/Create consignment note for SO-1/)!)
        expect(h.toastError).toHaveBeenCalledWith('Failed to create consignment note')
    })

    it('shows a typed refusal in plain language', async () => {
        h.createConsignment.mockResolvedValue({ ok: false, error: 'forbidden_scope', message: 'Your role does not allow this action.' })
        await mountPage()
        await click(button(/Create consignment note for SO-1/)!)
        expect(q('[data-testid="consignments-order-o-1"] [role="alert"]')?.textContent).toContain('Your role does not allow')
    })

    it('shows only the next legal events for each status', async () => {
        h.listConsignments.mockResolvedValue([
            consignment('c-1', 'o-1', 'created'),
            consignment('c-2', 'o-2', 'in_transit'),
            consignment('c-3', 'o-3', 'receipt_confirmed'),
        ])
        await mountPage()
        const c1 = q('[data-testid="consignment-c-1"]')!.textContent!
        expect(c1).toContain('Mark picked up')
        expect(c1).not.toContain('Raise dispute')
        const c2 = q('[data-testid="consignment-c-2"]')!.textContent!
        expect(c2).toContain('Record delivery')
        expect(c2).toContain('Raise dispute')
        expect(c2).not.toContain('Mark picked up')
        const c3 = q('[data-testid="consignment-c-3"]')!.textContent!
        expect(c3).toContain('Delivery complete')
        expect(c3).not.toContain('Raise dispute')
    })

    it('records an event with the expected version and refetches', async () => {
        h.listConsignments.mockResolvedValue([consignment('c-1', 'o-1', 'created', 3)])
        h.recordEvent.mockResolvedValue({ ok: true, replay: false, status: 'picked_up', version: 4 })
        await mountPage()
        await click(button(/Mark picked up/)!)
        expect(h.recordEvent).toHaveBeenCalledWith(
            expect.objectContaining({ consignmentId: 'c-1', event: 'pickup_scanned', expectedVersion: 3, note: null })
        )
        expect(typeof h.recordEvent.mock.calls[0][0].idempotencyKey).toBe('string')
        expect(h.toastSuccess).toHaveBeenCalledWith('Delivery updated')
        expect(h.listConsignments).toHaveBeenCalledTimes(2)
    })

    it('shows a version conflict message on the consignment', async () => {
        h.listConsignments.mockResolvedValue([consignment('c-1', 'o-1', 'created')])
        h.recordEvent.mockResolvedValue({ ok: false, error: 'version_conflict', message: 'This consignment changed. Reload to continue.', currentVersion: 2 })
        await mountPage()
        await click(button(/Mark picked up/)!)
        expect(q('[data-testid="consignment-c-1"] [role="alert"]')?.textContent).toContain('This consignment changed')
    })

    it('raises a dispute only after confirming, with the note', async () => {
        h.listConsignments.mockResolvedValue([consignment('c-1', 'o-1', 'in_transit')])
        h.recordEvent.mockResolvedValue({ ok: true, replay: false, status: 'disputed', version: 2 })
        await mountPage()
        await click(button(/^Raise dispute/)!)
        expect(h.recordEvent).not.toHaveBeenCalled()
        const note = q('#dispute-note-c-1') as HTMLTextAreaElement
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(note, 'Boxes crushed')
            note.dispatchEvent(new Event('input', { bubbles: true }))
        })
        await click(button(/Confirm dispute/)!)
        expect(h.recordEvent).toHaveBeenCalledWith(expect.objectContaining({ event: 'dispute_raised', note: 'Boxes crushed' }))
    })

    it('shows event history on demand', async () => {
        h.listConsignments.mockResolvedValue([consignment('c-1', 'o-1', 'picked_up')])
        h.listEvents.mockResolvedValue([
            { id: 'e-2', consignment_id: 'c-1', event: 'pickup_scanned', from_status: 'created', to_status: 'picked_up', note: 'At gate', version_after: 2, created_at: '2026-11-11T00:00:00Z' },
            { id: 'e-1', consignment_id: 'c-1', event: 'created', from_status: null, to_status: 'created', note: null, version_after: 1, created_at: '2026-11-10T00:00:00Z' },
        ])
        await mountPage()
        await click(button(/Show history/)!)
        expect(h.listEvents).toHaveBeenCalledWith('c-1')
        const history = q('[data-testid="consignment-history-c-1"]')!.textContent!
        expect(history).toContain('Picked up')
        expect(history).toContain('Note: At gate')
        expect(history).toContain('Consignment note created')
    })

    it('shows the QR payload with a copy action and the later note', async () => {
        h.listConsignments.mockResolvedValue([consignment('c-1', 'o-1', 'created')])
        h.getQrToken.mockResolvedValue({ ok: true, token: 'tok123' })
        const writeText = vi.fn().mockResolvedValue(undefined)
        Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
        await mountPage()
        await click(button(/Show QR for/)!)
        const block = q('[data-testid="consignment-qr-c-1"]')!
        expect(block.querySelector('pre')?.textContent).toBe('TRKOPT:v1:AGY/2026-27/000001:c-1:tok123')
        expect(block.textContent).toContain('QR image: later')
        await click(button(/Copy payload/)!)
        expect(writeText).toHaveBeenCalledWith('TRKOPT:v1:AGY/2026-27/000001:c-1:tok123')
    })

    it('explains a QR refusal for a role without dispatcher scope', async () => {
        h.listConsignments.mockResolvedValue([consignment('c-1', 'o-1', 'created')])
        h.getQrToken.mockResolvedValue({ ok: false, error: 'forbidden_scope', message: 'Your role does not allow this action.' })
        await mountPage()
        await click(button(/Show QR for/)!)
        expect(q('[data-testid="consignment-c-1"] [role="alert"]')?.textContent).toContain('Your role does not allow')
        expect(q('[data-testid="consignment-qr-c-1"]')).toBeNull()
    })

    it('copies the public tracking link and shows it for copying by hand', async () => {
        const token = 'a'.repeat(64)
        h.listConsignments.mockResolvedValue([consignment('c-1', 'o-1', 'created')])
        h.getTrackingLinkToken.mockResolvedValue({ ok: true, token })
        const writeText = vi.fn().mockResolvedValue(undefined)
        Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
        await mountPage()
        await click(button(/Copy tracking link for/)!)
        expect(h.getTrackingLinkToken).toHaveBeenCalledWith('c-1')
        expect(writeText).toHaveBeenCalledWith(`https://app.example/t/${token}`)
        expect(h.toastSuccess).toHaveBeenCalledWith('Tracking link copied')
        const input = q('[data-testid="consignment-tracking-link-c-1"] input') as HTMLInputElement
        expect(input.value).toBe(`https://app.example/t/${token}`)
        expect(q('[data-testid="consignment-tracking-link-c-1"]')!.textContent).toContain('no addresses, notes or amounts')
    })

    it('still shows the tracking link when the clipboard is blocked', async () => {
        const token = 'b'.repeat(64)
        h.listConsignments.mockResolvedValue([consignment('c-1', 'o-1', 'created')])
        h.getTrackingLinkToken.mockResolvedValue({ ok: true, token })
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) }, configurable: true })
        await mountPage()
        await click(button(/Copy tracking link for/)!)
        expect(h.toastSuccess).not.toHaveBeenCalledWith('Tracking link copied')
        expect((q('[data-testid="consignment-tracking-link-c-1"] input') as HTMLInputElement).value).toBe(`https://app.example/t/${token}`)
    })

    it('explains when the app has no website address for the link, and copies nothing', async () => {
        h.listConsignments.mockResolvedValue([consignment('c-1', 'o-1', 'created')])
        h.getTrackingLinkToken.mockResolvedValue({ ok: true, token: 'c'.repeat(64) })
        h.trackingLinkUrl.mockImplementationOnce(() => {
            throw new UserFacingError('This app build has no website address for sharing links.')
        })
        const writeText = vi.fn().mockResolvedValue(undefined)
        Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
        await mountPage()
        await click(button(/Copy tracking link for/)!)
        expect(writeText).not.toHaveBeenCalled()
        expect(q('[data-testid="consignment-c-1"] [role="alert"]')?.textContent).toContain('no website address')
        expect(q('[data-testid="consignment-tracking-link-c-1"]')).toBeNull()
    })

    it('explains a tracking link refusal and shows no link', async () => {
        h.listConsignments.mockResolvedValue([consignment('c-1', 'o-1', 'created')])
        h.getTrackingLinkToken.mockResolvedValue({ ok: false, error: 'forbidden_scope', message: 'Your role does not allow this action.' })
        await mountPage()
        await click(button(/Copy tracking link for/)!)
        expect(q('[data-testid="consignment-c-1"] [role="alert"]')?.textContent).toContain('Your role does not allow')
        expect(q('[data-testid="consignment-tracking-link-c-1"]')).toBeNull()
    })

    it('disables actions while a request is in flight', async () => {
        let release: (v: unknown) => void = () => {}
        h.createConsignment.mockReturnValue(new Promise((r) => { release = r }))
        await mountPage()
        await click(button(/Create consignment note for SO-1/)!)
        expect(text()).toContain('Creating…')
        expect(button(/Create consignment note for SO-2/)!.disabled).toBe(true)
        await act(async () => {
            release({ ok: true, replay: false, consignmentId: 'c-1', grNumber: 'G', status: 'created', version: 1 })
            await new Promise((r) => setTimeout(r, 0))
        })
    })
})

describe('AgencyConsignmentsPage consignee save failure', () => {
    const created = { ok: true, replay: false, consignmentId: 'c-1', grNumber: 'AGY/2026-27/000001', status: 'created', version: 1 }
    const nameInput = () => q('#create-consignee-name-o-1') as HTMLInputElement | null
    const phoneInput = () => q('#create-consignee-phone-o-1') as HTMLInputElement | null

    async function createWithConsignee() {
        h.createConsignment.mockResolvedValue(created)
        await mountPage()
        await type(nameInput()!, 'Suresh Traders')
        await type(phoneInput()!, '98200 11122')
        // From now on the order has its GR, as the server would report after the create.
        h.listConsignments.mockResolvedValue([consignment('c-1', 'o-1', 'created', 1)])
        await click(button(/Create consignment note for SO-1/)!)
    }

    it('keeps the typed consignee on a refusal and saves it again without creating a second GR', async () => {
        h.setConsignee
            .mockResolvedValueOnce({ ok: false, error: 'unknown', message: 'Failed to save the consignee' })
            .mockResolvedValueOnce({ ok: true, version: 2 })
        await createWithConsignee()

        expect(h.toastSuccess).toHaveBeenCalledWith('Consignment note AGY/2026-27/000001 created')
        expect(h.toastError).toHaveBeenCalledWith('Consignment note AGY/2026-27/000001 is saved, but the consignee was not: Failed to save the consignee')
        expect(nameInput()?.value).toBe('Suresh Traders')
        expect(phoneInput()?.value).toBe('98200 11122')
        expect(q('[data-testid="consignments-order-o-1"] [role="alert"]')?.textContent).toContain('Your entries are kept')
        expect(button(/Create consignment note for SO-1/)).toBeUndefined()

        await click(button(/Save consignee for SO-1/)!)
        expect(h.createConsignment).toHaveBeenCalledTimes(1)
        expect(h.setConsignee).toHaveBeenCalledTimes(2)
        expect(h.setConsignee).toHaveBeenLastCalledWith({ consignmentId: 'c-1', name: 'Suresh Traders', phone: '+919820011122', expectedVersion: 1 })
        expect(h.toastSuccess).toHaveBeenCalledWith('Consignee saved')
        expect(q('[data-testid="consignments-order-o-1"]')).toBeNull()
    })

    it('keeps the typed consignee when the save throws, and reports the GR as created', async () => {
        h.setConsignee.mockRejectedValueOnce(new Error('socket hang up'))
        await createWithConsignee()

        expect(h.toastSuccess).toHaveBeenCalledWith('Consignment note AGY/2026-27/000001 created')
        expect(h.toastError).not.toHaveBeenCalledWith('Failed to create consignment note')
        expect(nameInput()?.value).toBe('Suresh Traders')
        expect(phoneInput()?.value).toBe('98200 11122')
        expect(button(/Save consignee for SO-1/)).toBeDefined()
    })

    it('clears the form after a saved consignee, as before', async () => {
        h.setConsignee.mockResolvedValue({ ok: true, version: 2 })
        await createWithConsignee()

        expect(h.setConsignee).toHaveBeenCalledWith({ consignmentId: 'c-1', name: 'Suresh Traders', phone: '+919820011122', expectedVersion: 1 })
        expect(h.toastError).not.toHaveBeenCalled()
        expect(h.toastSuccess).toHaveBeenCalledWith('Consignment note AGY/2026-27/000001 created')
        expect(q('[data-testid="consignments-order-o-1"]')).toBeNull()
    })
})

describe('AgencyConsignmentsPage subscription guard', () => {
    it('shows the read-only prompt (not a generic failure) when create is refused with SB002', async () => {
        h.createConsignment.mockRejectedValue(sbError(SB002_ERROR))
        await mountPage()
        await click(button(/Create consignment note for SO-1/)!)
        expect(q('[role="alert"]')?.textContent).toContain('read-only')
        expect(h.toastError).not.toHaveBeenCalled()
    })

    it('disables Create GR with the explanation when writes are locked, but not when active or unknown', async () => {
        for (const status of ['grace', 'expired', 'cancelled'] as const) {
            await mountPage(gateFor(status))
            const b = button(/Create consignment note for SO-1/)!
            expect(b.disabled).toBe(true)
            expect(b.title).toContain('read-only')
            await act(async () => root!.unmount())
        container?.remove()
        }
        await mountPage(gateFor('active'))
        expect(button(/Create consignment note for SO-1/)!.disabled).toBe(false)
        await act(async () => root!.unmount())
        container?.remove()
        await mountPage(gateFor('none'))
        expect(button(/Create consignment note for SO-1/)!.disabled).toBe(false)
    })

    it('keeps event and QR actions open when writes are locked', async () => {
        h.listConsignments.mockResolvedValue([consignment('c-1', 'o-1', 'created')])
        await mountPage(gateFor('expired'))
        expect(button(/Mark picked up/)!.disabled).toBe(false)
        expect(button(/QR/)!.disabled).toBe(false)
    })

    it('filters the GR list by status and by GR or order reference, with a no-match message', async () => {
        h.listConsignments.mockResolvedValue([consignment('c-1', 'o-1', 'created'), consignment('c-2', 'o-2', 'delivered')])
        await mountPage()
        expect(q('[data-testid="consignment-c-1"]')).not.toBeNull()
        expect(q('[data-testid="consignment-c-2"]')).not.toBeNull()

        await type(q('#gr-status-filter') as HTMLSelectElement, 'delivered')
        expect(q('[data-testid="consignment-c-1"]')).toBeNull()
        expect(q('[data-testid="consignment-c-2"]')).not.toBeNull()

        await type(q('#gr-status-filter') as HTMLSelectElement, '')
        await type(q('#gr-search') as HTMLInputElement, 'SO-1')
        expect(q('[data-testid="consignment-c-1"]')).not.toBeNull()
        expect(q('[data-testid="consignment-c-2"]')).toBeNull()

        await type(q('#gr-search') as HTMLInputElement, 'nothing-matches')
        expect(q('[data-testid="consignments-no-match"]')).not.toBeNull()
    })
})

describe('AgencyConsignmentsPage client, route and order link', () => {
    it('shows Client · Pickup → Drop on each consignment row', async () => {
        h.listOrderRoutes.mockResolvedValue([
            { orderId: 'o-1', clientName: 'Sri Balaji Transport', pickupLabels: ['Pune Depot'], dropLabels: ['Delhi Store'] },
        ])
        h.listConsignments.mockResolvedValue([consignment('c-1', 'o-1', 'created')])
        await mountPage()
        expect(q('[data-testid="consignment-route-c-1"]')?.textContent).toBe('Sri Balaji Transport · Pune Depot → Delhi Store')
    })

    it('names the missing client and sites instead of guessing them', async () => {
        h.listConsignments.mockResolvedValue([consignment('c-2', 'o-2', 'created')])
        await mountPage()
        expect(q('[data-testid="consignment-route-c-2"]')?.textContent).toBe('Client unknown · pickup not set → drop not set')
    })

    it('links each order reference to the orders page and keeps Create GR for orders without a GR', async () => {
        h.listConsignments.mockResolvedValue([consignment('c-1', 'o-1', 'created')])
        await mountPage()
        const link = q('[data-testid="consignment-order-link-c-1"]') as HTMLAnchorElement | null
        expect(link?.getAttribute('href')).toBe('/agency/orders/import')
        expect(link?.textContent).toBe('SO-1')
        expect(button(/Create consignment note for SO-2/)).toBeTruthy()
    })
})

describe('AgencyConsignmentsPage accessibility', () => {
    const nameOf = (el: Element | null) => {
        const id = el?.getAttribute('aria-labelledby')
        return (id && document.getElementById(id)?.textContent) || ''
    }

    it('names the order and consignment lists', async () => {
        h.listOrders.mockResolvedValue([order('o-2', 'SO-2')])
        h.listConsignments.mockResolvedValue([consignment('c-1', 'o-1', 'in_transit')])
        await mountPage()
        expect(nameOf(q('[data-testid="consignments-orders"] ul'))).toContain('Orders waiting for a consignment note')
        expect(nameOf(q('[data-testid="consignments-list"] ul'))).toContain('Consignments')
    })

    it('moves focus into the dispute note on open and back to Raise dispute on Keep as is', async () => {
        h.listConsignments.mockResolvedValue([consignment('c-1', 'o-1', 'in_transit')])
        await mountPage()
        const trigger = button(/^Raise dispute/)!
        await click(trigger)
        expect(q('[role="alertdialog"]')?.getAttribute('aria-label')).toContain('Raise a dispute for')
        expect(document.activeElement).toBe(q('#dispute-note-c-1'))
        await click(button(/Keep as is/)!)
        expect(document.activeElement).toBe(trigger)
    })

    it('keeps the page working when invoices cannot be loaded, and shows saved invoices per GR', async () => {
        h.listConsignments.mockResolvedValue([consignment('c-1', 'o-1', 'in_transit'), consignment('c-2', 'o-2', 'created')])
        h.listGoodsInvoices.mockRejectedValueOnce(new UserFacingError('Failed to load invoices'))
        await mountPage()
        expect(q('[data-testid="consignment-c-1"]')).not.toBeNull()
        expect(q('[data-testid="goods-invoices-c-1"]')?.textContent).toContain('Invoices could not be loaded')
        h.listGoodsInvoices.mockResolvedValueOnce({
            revisions: new Map([['c-1', 1], ['c-2', 0]]),
            invoices: new Map([['c-1', [{ invoiceNumber: 'INV-9', invoiceDate: null, invoiceValue: 1000, ewayBillNumber: null, packages: null }]]]),
        })
        if (root) await act(async () => root!.unmount())
        container?.remove()
        await mountPage()
        expect(q('[data-testid="goods-invoices-c-1"]')?.textContent).toContain('INV-9')
        expect(q('[data-testid="goods-invoices-c-2"]')?.textContent).toContain('No invoices on this LR yet.')
    })

    async function fill(sel: string, value: string) {
        const el = q(sel) as HTMLInputElement | HTMLTextAreaElement
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
        await act(async () => {
            Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value)
            el.dispatchEvent(new Event('input', { bubbles: true }))
        })
    }
    async function submitDelivery() {
        await act(async () => {
            q('[data-testid="delivery-c-1-form"]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
            await new Promise((r) => setTimeout(r, 0))
        })
    }

    it('records a delivery with the receiver, condition and code, then refetches', async () => {
        h.listConsignments.mockResolvedValue([consignment('c-1', 'o-1', 'in_transit', 5)])
        h.recordDelivery.mockResolvedValue({ ok: true, replay: false, status: 'delivered', version: 6, codeConfirmed: true })
        await mountPage()
        await click(button(/^Record delivery/)!)
        expect(h.recordEvent).not.toHaveBeenCalled()
        expect(document.activeElement?.id).toBe('delivery-c-1-received-by')
        await fill('#delivery-c-1-received-by', '  Suresh Kumar ')
        await fill('#delivery-c-1-code', '12 34')
        await submitDelivery()
        expect(h.recordDelivery).toHaveBeenCalledWith(
            expect.objectContaining({ consignmentId: 'c-1', expectedVersion: 5, receivedBy: 'Suresh Kumar', condition: 'good', note: null, deliveryCode: '1234' })
        )
        expect(h.toastSuccess).toHaveBeenCalledWith('Delivery recorded, code confirmed')
        expect(h.listConsignments).toHaveBeenCalledTimes(2)
        expect(q('[data-testid="delivery-c-1-form"]')).toBeNull()
    })

    it('checks the delivery form before sending, and shows a wrong-code refusal', async () => {
        h.listConsignments.mockResolvedValue([consignment('c-1', 'o-1', 'in_transit', 5)])
        h.recordDelivery.mockResolvedValue({ ok: false, error: 'code_incorrect', message: 'That delivery code is wrong. 4 tries left.', attemptsRemaining: 4 })
        await mountPage()
        await click(button(/^Record delivery/)!)
        await submitDelivery()
        expect(q('[data-testid="delivery-c-1-form"] [role="alert"]')?.textContent).toContain('Enter the name')
        await fill('#delivery-c-1-received-by', 'Suresh')
        const damaged = q('input[name="delivery-c-1-condition"][value="damaged"]') as HTMLInputElement
        await click(damaged as unknown as HTMLButtonElement)
        await submitDelivery()
        expect(q('[data-testid="delivery-c-1-form"] [role="alert"]')?.textContent).toContain('what was damaged or short')
        await fill('#delivery-c-1-note', '2 cartons wet')
        await fill('#delivery-c-1-code', '12a')
        await submitDelivery()
        expect(q('[data-testid="delivery-c-1-form"] [role="alert"]')?.textContent).toContain('4 digits')
        expect(h.recordDelivery).not.toHaveBeenCalled()
        await fill('#delivery-c-1-code', '9999')
        await submitDelivery()
        expect(h.recordDelivery).toHaveBeenCalledWith(expect.objectContaining({ condition: 'damaged', note: '2 cartons wet', deliveryCode: '9999' }))
        expect(q('[data-testid="delivery-c-1-form"] [role="alert"]')?.textContent).toContain('4 tries left')
        expect(q('[data-testid="delivery-c-1-form"]')).not.toBeNull()
    })

    it('offers the proof of delivery PDF once delivered, and explains a refusal', async () => {
        h.listConsignments.mockResolvedValue([
            consignment('c-1', 'o-1', 'delivered'),
            consignment('c-2', 'o-2', 'in_transit'),
        ])
        const proof = { grNumber: 'AGY/2026-27/000001' }
        h.getDeliveryProof.mockResolvedValueOnce({ ok: true, proof }).mockResolvedValueOnce({ ok: false, error: 'not_found', message: 'This consignment could not be found. Reload to continue.' })
        await mountPage()
        expect(q('[data-testid="consignment-proof-button-c-2"]')).toBeNull()
        const b = q('[data-testid="consignment-proof-button-c-1"]') as HTMLButtonElement
        await click(b)
        expect(h.getDeliveryProof).toHaveBeenCalledWith('c-1')
        expect(h.downloadProofPdf).toHaveBeenCalledWith(proof)
        await click(b)
        expect(q('[data-testid="consignment-c-1"] [role="alert"]')?.textContent).toContain('could not be found')
    })

    it('prints the GR with the QR image, and still prints it when the QR cannot be loaded (OPS-11)', async () => {
        h.listConsignments.mockResolvedValue([consignment('c-1', 'o-1', 'created')])
        const print = { grNumber: 'AGY/2026-27/000001' }
        h.getGrPrint.mockResolvedValue({ ok: true, print })
        h.getQrToken
            .mockResolvedValueOnce({ ok: true, token: 'tok123' })
            .mockResolvedValueOnce({ ok: false, error: 'forbidden_scope', message: 'Your role does not allow this action.' })
        await mountPage()
        const b = q('[data-testid="consignment-gr-print-button-c-1"]') as HTMLButtonElement
        expect(b.textContent).toContain('Print GR')
        await click(b)
        expect(h.getGrPrint).toHaveBeenCalledWith('c-1')
        expect(h.downloadGrPdf).toHaveBeenLastCalledWith(print, 'TRKOPT:v1:AGY/2026-27/000001:c-1:tok123')
        await click(b)
        expect(h.downloadGrPdf).toHaveBeenLastCalledWith(print, null)
        expect(q('[data-testid="consignment-c-1"] [role="status"]')?.textContent).toContain('without the QR code')
    })

    it('explains a refused GR print and prints nothing (OPS-11)', async () => {
        h.listConsignments.mockResolvedValue([consignment('c-1', 'o-1', 'created')])
        h.getGrPrint.mockResolvedValue({ ok: false, error: 'forbidden_scope', message: 'Your access scope does not allow this action.' })
        await mountPage()
        await click(q('[data-testid="consignment-gr-print-button-c-1"]') as HTMLButtonElement)
        expect(h.downloadGrPdf).not.toHaveBeenCalled()
        expect(q('[data-testid="consignment-c-1"] [role="alert"]')?.textContent).toContain('does not allow')
    })
})

describe('AgencyConsignmentsPage e-way bill expiry (#138)', () => {
    it('lists LRs on the road whose e-way bill expires within 12 hours, above the list', async () => {
        h.listConsignments.mockResolvedValue([consignment('c-1', 'o-1', 'in_transit'), consignment('c-2', 'o-2', 'delivered')])
        const soon = new Date(Date.now() + 2 * 3_600_000).toISOString()
        const inv = { invoiceNumber: 'INV-1', invoiceDate: null, invoiceValue: 500, ewayBillNumber: '123456789012', packages: null, ewayValidUntil: soon }
        h.listGoodsInvoices.mockResolvedValue({
            revisions: new Map([['c-1', 1], ['c-2', 1]]),
            invoices: new Map([['c-1', [inv]], ['c-2', [{ ...inv, invoiceNumber: 'INV-2' }]]]),
        })
        await mountPage()
        const box = q('[data-testid="eway-expiry-alerts"]')
        expect(box?.textContent).toContain('AGY/2026-27/000001')
        expect(box?.textContent).toContain('expires on')
        expect(box?.textContent).not.toContain('000002')
    })
})

describe('AgencyConsignmentsPage detention (#136)', () => {
    it('shows a collapsed waiting time and detention section on each LR', async () => {
        h.listConsignments.mockResolvedValue([consignment('c-1', 'o-1', 'in_transit')])
        await mountPage()
        const toggle = q('[data-testid="detention-toggle-c-1"]')
        expect(toggle?.textContent).toContain('Waiting time and detention')
        expect(toggle?.getAttribute('aria-expanded')).toBe('false')
    })
})
