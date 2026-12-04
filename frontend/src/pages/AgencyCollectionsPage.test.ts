import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// #70 to-pay / COD: the finance reconciliation page. Finance only; a deposit must match the ticked collections exactly.

const h = vi.hoisted(() => ({
    allowed: true,
    readReconciliation: vi.fn(),
    listUndepositedCollections: vi.fn(),
    depositCollections: vi.fn(),
}))

vi.mock('../hooks/useAgencyAccess', () => ({
    useAgencyAccess: () => ({ canAct: () => h.allowed, canRead: () => h.allowed }),
}))
vi.mock('../lib/supabase', () => ({ supabase: {} }))
vi.mock('../utils/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('../services/agencyCollectionsApi', () => ({
    readReconciliation: h.readReconciliation,
    listUndepositedCollections: h.listUndepositedCollections,
    depositCollections: h.depositCollections,
}))

import AgencyCollectionsPage from './AgencyCollectionsPage'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const ROW = {
    consignment_id: 'c-1',
    gr_number: 'AGY/2026-27/000001',
    status: 'delivered',
    freight_terms: 'to_pay',
    expected_paise: 150000,
    collected_paise: 50000,
    deposited_paise: 0,
    variance_paise: 100000,
}

const COLLECTION = {
    id: 'col-1',
    consignment_id: 'c-1',
    amount_paise: 50000,
    mode: 'cash',
    collected_on: '2026-12-03',
    reference: null,
    deposit_id: null,
    created_at: '2026-12-03T10:00:00Z',
}

let root: Root | null = null
let container: HTMLElement | null = null

async function mount() {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(createElement(AgencyCollectionsPage))
    })
    await act(async () => {
        await new Promise((r) => setTimeout(r, 0))
    })
}

const text = () => container!.textContent || ''
const button = (name: string) =>
    Array.from(container!.querySelectorAll('button')).find((b) => (b.textContent || '').trim() === name) as HTMLButtonElement | undefined

async function click(el: HTMLElement | null | undefined) {
    expect(el).toBeTruthy()
    await act(async () => {
        el!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        await new Promise((r) => setTimeout(r, 0))
    })
}

async function type(el: HTMLInputElement | null | undefined, value: string) {
    expect(el).toBeTruthy()
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(el, value)
        el!.dispatchEvent(new Event('input', { bubbles: true }))
    })
}

beforeEach(() => {
    h.allowed = true
    h.readReconciliation.mockReset()
    h.listUndepositedCollections.mockReset()
    h.depositCollections.mockReset()
    h.readReconciliation.mockResolvedValue({ ok: true, rows: [ROW] })
    h.listUndepositedCollections.mockResolvedValue({
        collections: [COLLECTION],
        grByConsignment: new Map([['c-1', 'AGY/2026-27/000001']]),
    })
    h.depositCollections.mockResolvedValue({ ok: true, depositId: 'dep-1', replay: false })
})

afterEach(() => {
    act(() => root?.unmount())
    container?.remove()
    root = null
    container = null
})

describe('AgencyCollectionsPage', () => {
    it('shows a permission message and reads nothing for a non-finance role', async () => {
        h.allowed = false
        await mount()
        expect(text()).toContain('Collections are for finance staff')
        expect(h.readReconciliation).not.toHaveBeenCalled()
        expect(h.listUndepositedCollections).not.toHaveBeenCalled()
    })

    it('loads the reconciliation and shows the totals and each LR with its variance in plain words', async () => {
        await mount()
        expect(h.readReconciliation).toHaveBeenCalled()
        expect(text()).toContain('Expected COD')
        expect(text()).toContain('₹1,500.00')
        expect(text()).toContain('AGY/2026-27/000001')
        expect(text()).toContain('₹1,000.00 still to collect')
    })

    it('shows an empty message when no COD LR falls in the range', async () => {
        h.readReconciliation.mockResolvedValue({ ok: true, rows: [] })
        await mount()
        expect(text()).toContain('No COD LRs in this range.')
    })

    it('shows the server message when the reconciliation is refused', async () => {
        h.readReconciliation.mockResolvedValue({ ok: false, error: 'invalid_range', message: 'Choose a valid date range, from the earlier day to the later day.' })
        await mount()
        expect(text()).toContain('Choose a valid date range')
    })

    it('keeps the deposit button disabled until collections are ticked, then refuses a mismatched amount', async () => {
        await mount()
        const record = () => button('Record deposit')
        expect(record()?.disabled).toBe(true)

        await click(container!.querySelector('#collection-col-1') as HTMLElement | null)
        expect(record()?.disabled).toBe(false)

        await type(container!.querySelector('#collections-deposit-amount') as HTMLInputElement, '499.99')
        await click(record())
        expect(text()).toContain('The ticked collections total ₹500.00. The deposit must match that exactly.')
        expect(h.depositCollections).not.toHaveBeenCalled()
    })

    it('records a deposit of exactly the ticked collections', async () => {
        await mount()
        await click(container!.querySelector('#collection-col-1') as HTMLElement | null)
        await type(container!.querySelector('#collections-deposit-amount') as HTMLInputElement, '500')
        await click(button('Record deposit'))
        expect(h.depositCollections).toHaveBeenCalledWith(
            expect.objectContaining({ collectionIds: ['col-1'], depositedPaise: 50000 })
        )
        expect(text()).toContain('Deposit recorded for ₹500.00.')
    })
})
