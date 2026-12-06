import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// BOOK-11: the agency sees and copies the code customers use to send it a booking.

const h = vi.hoisted(() => ({ get: vi.fn(), toastSuccess: vi.fn(), toastError: vi.fn(), writeText: vi.fn() }))
vi.mock('../services/agencySupabaseApi', () => ({ agencyShareCodeApi: { get: h.get } }))
vi.mock('react-hot-toast', () => ({ default: { success: h.toastSuccess, error: h.toastError } }))
vi.mock('../utils/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))

import AgencyShareCodeCard from './AgencyShareCodeCard'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root | null = null
let container: HTMLElement | null = null

async function mount() {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(createElement(AgencyShareCodeCard))
        for (let i = 0; i < 10; i++) await Promise.resolve()
    })
}

const button = (label: string) =>
    Array.from(container!.querySelectorAll('button')).find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined

async function click(el: HTMLElement) {
    await act(async () => {
        el.click()
        for (let i = 0; i < 10; i++) await Promise.resolve()
    })
}

beforeEach(() => {
    vi.clearAllMocks()
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: h.writeText }, configurable: true })
    h.writeText.mockResolvedValue(undefined)
})
afterEach(async () => {
    if (root) await act(async () => root!.unmount())
    root = null
    container?.remove()
    container = null
})

describe('AgencyShareCodeCard', () => {
    it('shows the agency code and copies it', async () => {
        h.get.mockResolvedValue('AB3DEF7H')
        await mount()
        expect(container!.querySelector('[data-testid="agency-share-code"]')?.textContent).toBe('AB3D EF7H')
        await click(button('Copy code')!)
        expect(h.writeText).toHaveBeenCalledWith('AB3DEF7H')
        expect(h.toastSuccess).toHaveBeenCalledWith('Agency code copied')
    })

    it('offers a retry when the code cannot be loaded', async () => {
        h.get.mockRejectedValueOnce(new Error('Could not load your agency code')).mockResolvedValueOnce('AB3DEF7H')
        await mount()
        expect(container!.querySelector('[role="alert"]')?.textContent).toContain('Could not load your agency code')
        await click(button('Retry')!)
        expect(container!.querySelector('[data-testid="agency-share-code"]')?.textContent).toBe('AB3D EF7H')
    })
})
