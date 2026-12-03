import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// #70: cartons on an LR — load on demand, edit against the revision read, local checks with the bad
// box focused, conflict and lock handling, and labels printed from a fresh read.

const h = vi.hoisted(() => ({
    readCartons: vi.fn(),
    setCartons: vi.fn(),
    downloadLabelsPdf: vi.fn(),
    toastSuccess: vi.fn(),
}))

vi.mock('react-hot-toast', () => ({ default: { success: h.toastSuccess, error: vi.fn() } }))
vi.mock('../../utils/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('../../services/agencyConsignmentsApi', () => ({
    agencyConsignmentsApi: { readCartons: h.readCartons, setCartons: h.setCartons },
}))
vi.mock('../../lib/cartons', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../lib/cartons')>()),
    downloadLabelsPdf: h.downloadLabelsPdf,
}))

import CartonsPanel from './CartonsPanel'
import type { CartonLine, CartonsRead } from '../../lib/cartons'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const FANS: CartonLine = { description: 'Ceiling fans', count: 12, weightKg: 8.5, lengthCm: 40, widthCm: 30, heightCm: 30 }
const read = (over: Partial<CartonsRead> = {}): CartonsRead => ({
    revision: 4,
    status: 'created',
    grNumber: 'AGY/2026-27/000001',
    agencyName: 'Alpha Transport Pvt Ltd',
    clientName: 'Acme Foods',
    pickups: [],
    drops: [],
    lines: [FANS],
    ...over,
})

let root: Root | null = null
let container: HTMLElement | null = null

async function mount() {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(createElement(CartonsPanel, { consignmentId: 'c-1', grNumber: 'AGY/2026-27/000001' }))
    })
}

const text = () => container!.textContent || ''
const button = (re: RegExp) =>
    Array.from(container!.querySelectorAll('button')).find((b) => re.test(b.textContent || '') || re.test(b.getAttribute('aria-label') || '')) as
        | HTMLButtonElement
        | undefined
const input = (index: number, key: string) => container!.querySelector(`#cartons-c-1-${index}-${key}`) as HTMLInputElement

async function click(b: HTMLButtonElement | undefined) {
    expect(b).toBeTruthy()
    await act(async () => {
        b!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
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
    h.readCartons.mockReset()
    h.setCartons.mockReset()
    h.downloadLabelsPdf.mockReset()
    h.toastSuccess.mockReset()
})

afterEach(() => {
    act(() => root?.unmount())
    container?.remove()
    root = null
    container = null
})

describe('CartonsPanel', () => {
    it('loads only when opened, then shows the total and each line', async () => {
        h.readCartons.mockResolvedValue({ ok: true, read: read() })
        await mount()
        expect(h.readCartons).not.toHaveBeenCalled()
        await click(button(/Show cartons/))
        expect(h.readCartons).toHaveBeenCalledWith('c-1')
        expect(text()).toContain('12 cartons · 102 kg · 0.432 m³')
        expect(text()).toContain('12 × Ceiling fans · 40 × 30 × 30 cm · 8.5 kg each')
        expect(button(/Edit cartons/)).toBeTruthy()
    })

    it('saves against the revision the editor was read at', async () => {
        h.readCartons.mockResolvedValueOnce({ ok: true, read: read() }).mockResolvedValueOnce({ ok: true, read: read({ revision: 6 }) })
        h.setCartons.mockResolvedValue({ ok: true, revision: 7, lines: [{ ...FANS, count: 10 }] })
        await mount()
        await click(button(/Show cartons/))
        h.readCartons.mockResolvedValue({ ok: true, read: read({ revision: 7, lines: [{ ...FANS, count: 10 }] }) })
        await click(button(/Edit cartons/))
        expect(document.activeElement?.id).toBe('cartons-c-1-0-count')
        await type(input(0, 'count'), '10')
        await click(button(/Save cartons/))
        expect(h.setCartons).toHaveBeenCalledWith({ consignmentId: 'c-1', lines: [{ ...FANS, count: 10 }], expectedRevision: 6 })
        expect(h.toastSuccess).toHaveBeenCalledWith('Cartons saved')
        expect(text()).toContain('10 cartons')
    })

    it('stops a bad line before saving and focuses the box', async () => {
        h.readCartons.mockResolvedValue({ ok: true, read: read() })
        await mount()
        await click(button(/Show cartons/))
        await click(button(/Edit cartons/))
        await type(input(0, 'heightCm'), '')
        await click(button(/Save cartons/))
        expect(h.setCartons).not.toHaveBeenCalled()
        expect(text()).toContain('Line 1: enter length, width and height together')
        expect(document.activeElement?.id).toBe('cartons-c-1-0-lengthCm')
    })

    it('on a conflict, closes the editor and shows the latest list', async () => {
        h.readCartons.mockResolvedValue({ ok: true, read: read() })
        h.setCartons.mockResolvedValue({ ok: false, error: 'version_conflict', message: 'x', currentRevision: 9 })
        await mount()
        await click(button(/Show cartons/))
        await click(button(/Edit cartons/))
        await click(button(/Save cartons/))
        expect(text()).toContain('Someone else changed these cartons')
        expect(button(/Save cartons/)).toBeUndefined()
    })

    it('does not offer editing once the truck has left', async () => {
        h.readCartons.mockResolvedValue({ ok: true, read: read({ status: 'in_transit' }) })
        await mount()
        await click(button(/Show cartons/))
        expect(button(/Edit cartons/)).toBeUndefined()
        expect(text()).toContain('Cartons are locked once the truck leaves.')
        expect(button(/Carton labels/)).toBeTruthy()
    })

    it('prints labels from a fresh read', async () => {
        h.readCartons.mockResolvedValueOnce({ ok: true, read: read() }).mockResolvedValueOnce({ ok: true, read: read({ revision: 5 }) })
        await mount()
        await click(button(/Show cartons/))
        await click(button(/Carton labels/))
        expect(h.readCartons).toHaveBeenCalledTimes(2)
        expect(h.downloadLabelsPdf).toHaveBeenCalledWith(expect.objectContaining({ revision: 5 }))
    })

    it('shows a refusal from the read and offers no labels with no cartons', async () => {
        h.readCartons.mockResolvedValueOnce({ ok: false, error: 'not_found', message: 'This consignment could not be found. Reload to continue.' })
        await mount()
        await click(button(/Show cartons/))
        expect(text()).toContain('could not be found')
        await click(button(/Hide cartons/))
        h.readCartons.mockResolvedValue({ ok: true, read: read({ lines: [] }) })
        await click(button(/Show cartons/))
        expect(text()).toContain('No cartons on this LR yet.')
        expect(button(/Carton labels/)).toBeUndefined()
        expect(button(/Add cartons/)).toBeTruthy()
    })
})
