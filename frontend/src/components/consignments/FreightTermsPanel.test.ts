import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// #70 to-pay / COD: the freight terms and COD section of one LR. Collapsed by default; terms are edited only until
// pickup; a collection is recorded only once delivered and never beyond the COD still due.

const h = vi.hoisted(() => ({
    setFreightTerms: vi.fn(),
    recordCollection: vi.fn(),
    listConsignmentCollections: vi.fn(),
}))

vi.mock('../../lib/supabase', () => ({ supabase: {} }))
vi.mock('../../utils/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('../../services/agencyCollectionsApi', () => ({
    setFreightTerms: h.setFreightTerms,
    recordCollection: h.recordCollection,
    listConsignmentCollections: h.listConsignmentCollections,
}))

import FreightTermsPanel, { type FreightTermsPanelProps } from './FreightTermsPanel'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

function props(over: Partial<FreightTermsPanelProps> = {}): FreightTermsPanelProps {
    return {
        consignmentId: 'c-1',
        grNumber: 'AGY/2026-27/000001',
        status: 'created',
        version: 3,
        freightTerms: 'to_pay',
        codAmountPaise: 150000,
        canManage: true,
        canRecord: true,
        onSaved: vi.fn(),
        ...over,
    }
}

let root: Root | null = null
let container: HTMLElement | null = null

async function mount(p: FreightTermsPanelProps) {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(createElement(FreightTermsPanel, p))
    })
}

const text = () => container!.textContent || ''
const toggle = () => container!.querySelector('[data-testid="freight-toggle-c-1"]') as HTMLButtonElement
const form = (label: string) => container!.querySelector(`form[aria-label="${label}"]`) as HTMLFormElement | null
const inputByLabel = (fragment: string) =>
    Array.from(container!.querySelectorAll('input')).find((el) => (container!.querySelector(`label[for="${el.id}"]`)?.textContent || '').includes(fragment)) as HTMLInputElement | undefined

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

async function submit(f: HTMLFormElement | null) {
    expect(f).toBeTruthy()
    await act(async () => {
        f!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
        await new Promise((r) => setTimeout(r, 0))
    })
}

async function openPanel() {
    await click(toggle())
    await act(async () => {
        await new Promise((r) => setTimeout(r, 0))
    })
}

beforeEach(() => {
    h.setFreightTerms.mockReset()
    h.recordCollection.mockReset()
    h.listConsignmentCollections.mockReset()
    h.listConsignmentCollections.mockResolvedValue([])
    h.setFreightTerms.mockResolvedValue({ ok: true, version: 4 })
    h.recordCollection.mockResolvedValue({ ok: true, collectionId: 'col-1', replay: false })
})

afterEach(() => {
    act(() => root?.unmount())
    container?.remove()
    root = null
    container = null
})

describe('FreightTermsPanel', () => {
    it('is collapsed by default, shows the terms and COD in the summary, and reads nothing until opened', async () => {
        await mount(props())
        expect(text()).toContain('Freight terms and COD')
        expect(text()).toContain('To pay')
        expect(text()).toContain('₹1,500.00')
        expect(h.listConsignmentCollections).not.toHaveBeenCalled()
    })

    it('lets dispatch set the terms and COD while the goods are not yet picked up', async () => {
        await mount(props())
        await openPanel()
        expect(form('Edit the freight terms of AGY/2026-27/000001')).toBeTruthy()
        expect(inputByLabel('COD amount')?.value).toBe('1500.00')
    })

    it('refuses a bad COD amount in place and sends nothing', async () => {
        await mount(props())
        await openPanel()
        await type(inputByLabel('COD amount') ?? null, 'lots')
        await submit(form('Edit the freight terms of AGY/2026-27/000001'))
        expect(text()).toContain('Enter the COD amount in rupees')
        expect(h.setFreightTerms).not.toHaveBeenCalled()
    })

    it('saves the terms at the version the page last read, in paise, and reports success', async () => {
        const onSaved = vi.fn()
        await mount(props({ onSaved }))
        await openPanel()
        await type(inputByLabel('COD amount') ?? null, '2,000.50')
        await submit(form('Edit the freight terms of AGY/2026-27/000001'))
        expect(h.setFreightTerms).toHaveBeenCalledWith({
            consignmentId: 'c-1',
            terms: 'to_pay',
            codAmountPaise: 200050,
            expectedVersion: 3,
        })
        expect(text()).toContain('Freight terms saved.')
        expect(onSaved).toHaveBeenCalled()
    })

    it('shows the fixed state and no terms form once the goods are on the way', async () => {
        await mount(props({ status: 'in_transit' }))
        await openPanel()
        expect(form('Edit the freight terms of AGY/2026-27/000001')).toBeNull()
        expect(text()).toContain('fixed once the goods are on the way')
    })

    it('shows the collected so far and the amount still due once the consignment has collections', async () => {
        h.listConsignmentCollections.mockResolvedValue([
            { id: 'col-1', consignment_id: 'c-1', amount_paise: 50000, mode: 'cash', collected_on: '2026-12-03', reference: null, deposit_id: null, created_at: '2026-12-03T10:00:00Z' },
        ])
        await mount(props({ status: 'delivered' }))
        await openPanel()
        expect(text()).toContain('Collected ₹500.00 of ₹1,500.00, ₹1,000.00 still due')
        expect(container!.querySelector('ul[aria-label="Recorded collections"]')).toBeTruthy()
    })

    it('records a collection after delivery, and refuses one larger than the COD still due', async () => {
        h.listConsignmentCollections.mockResolvedValue([
            { id: 'col-1', consignment_id: 'c-1', amount_paise: 50000, mode: 'cash', collected_on: '2026-12-03', reference: null, deposit_id: null, created_at: '2026-12-03T10:00:00Z' },
        ])
        await mount(props({ status: 'delivered' }))
        await openPanel()
        const recordForm = form('Record a collection for AGY/2026-27/000001')
        expect(recordForm).toBeTruthy()
        await type(inputByLabel('Amount received') ?? null, '1500')
        await submit(recordForm)
        expect(text()).toContain('Only ₹1,000.00 is still due on this LR.')
        expect(h.recordCollection).not.toHaveBeenCalled()
    })

    it('does not offer to record before delivery', async () => {
        await mount(props({ status: 'picked_up' }))
        await openPanel()
        expect(form('Record a collection for AGY/2026-27/000001')).toBeNull()
        expect(text()).toContain('A collection can be recorded once the goods are delivered.')
    })

    it('shows a viewer the terms and COD only, with no form and no collection read', async () => {
        await mount(props({ canManage: false, canRecord: false }))
        await openPanel()
        expect(text()).toContain('The collection details are not shown for your staff role.')
        expect(form('Edit the freight terms of AGY/2026-27/000001')).toBeNull()
        expect(h.listConsignmentCollections).not.toHaveBeenCalled()
    })
})
