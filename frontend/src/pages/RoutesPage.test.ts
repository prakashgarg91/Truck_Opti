import { act } from 'react'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Route optimiser on the Routes page: the typed order is compared with the optimised order,
// the preview shows km saved, estimated time and the estimate label, nothing is saved until the
// user confirms, the subscription limit gates both steps, and unknown places are reported.

const h = vi.hoisted(() => ({
    getAll: vi.fn(),
    create: vi.fn(),
    checkLimit: vi.fn(),
    showUpgradePrompt: vi.fn(),
    toastError: vi.fn(),
}))

vi.mock('react-hot-toast', () => ({ default: { error: h.toastError, success: vi.fn() } }))
vi.mock('../utils/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('../stores/languageStore', () => ({ useLanguageStore: () => ({ language: 'en' }) }))
vi.mock('../stores/authStore', () => ({ useAuthStore: () => ({ user: { id: 'user-1' } }) }))
vi.mock('../hooks/useSubscription', () => ({
    useSubscription: () => ({ checkLimit: h.checkLimit, showUpgradePrompt: h.showUpgradePrompt }),
}))
vi.mock('../components/MapViewWrapper', () => ({ default: () => null }))
vi.mock('../services/supabaseApi', () => ({
    routesSupabaseApi: { getAll: h.getAll, create: h.create },
}))

import RoutesPage from './RoutesPage'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root | null = null
let container: HTMLElement | null = null

async function flush() {
    await act(async () => {
        await new Promise((r) => setTimeout(r, 0))
    })
}

async function mountPage(): Promise<HTMLElement> {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(createElement(RoutesPage))
        await new Promise((r) => setTimeout(r, 0))
    })
    await flush()
    return container
}

beforeEach(() => {
    vi.clearAllMocks()
    h.getAll.mockResolvedValue([])
    h.create.mockResolvedValue({ id: 'new-route' })
    h.checkLimit.mockResolvedValue(true)
})

afterEach(async () => {
    if (root) {
        await act(async () => root!.unmount())
        root = null
    }
    container?.remove()
    container = null
})

const text = () => (container as HTMLElement).textContent || ''
const button = (re: RegExp) =>
    Array.from((container as HTMLElement).querySelectorAll('button')).find((b) => re.test(b.textContent || '')) as
        | HTMLButtonElement
        | undefined
const inputByPlaceholder = (placeholder: string) =>
    (container as HTMLElement).querySelector(`input[placeholder="${placeholder}"]`) as HTMLInputElement | null

async function setValue(input: HTMLInputElement | null, value: string) {
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
        input?.dispatchEvent(new Event('input', { bubbles: true }))
        await new Promise((r) => setTimeout(r, 0))
    })
}

async function click(b: HTMLButtonElement | undefined) {
    await act(async () => {
        b?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        await new Promise((r) => setTimeout(r, 0))
    })
    await flush()
}

async function openModalWith(start: string, destinations: string[]) {
    await click(button(/New Route/))
    await setValue(inputByPlaceholder('e.g. Mumbai Warehouse A'), start)
    await setValue(inputByPlaceholder('Destination 1'), destinations[0])
    for (let i = 1; i < destinations.length; i++) {
        await click(button(/Add Another Stop/))
        await setValue(inputByPlaceholder(`Destination ${i + 1}`), destinations[i])
    }
}

const ESTIMATE_LABEL = 'Estimated road distance (straight line x 1.3); live traffic and exact roads are not used'

describe('RoutesPage route optimiser', () => {
    it('shows the empty state when there are no routes', async () => {
        await mountPage()
        expect(text()).toContain('No routes found')
    })

    it('shows the optimised order, km saved, time and the estimate label before saving', async () => {
        await mountPage()
        await openModalWith('Mumbai', ['Delhi', 'Pune'])
        await click(button(/Generate Best Route/))

        const items = Array.from((container as HTMLElement).querySelectorAll('ol li')).map((li) => li.textContent)
        expect(items).toEqual(['Pune', 'Delhi'])
        expect(text()).toContain('Optimised order')
        expect(text()).toContain('Saved')
        expect(text()).toContain('Estimated time:')
        expect(text()).toContain(ESTIMATE_LABEL)
        expect(h.create).not.toHaveBeenCalled()
    })

    it('saves the optimised order with the estimated distance and time', async () => {
        await mountPage()
        await openModalWith('Mumbai', ['Delhi', 'Pune'])
        await click(button(/Generate Best Route/))
        await click(button(/Save optimised route/))

        expect(h.create).toHaveBeenCalledTimes(1)
        const payload = h.create.mock.calls[0][0]
        expect(payload.destinations).toEqual(['Pune', 'Delhi'])
        expect(payload.start_location).toBe('Mumbai')
        expect(payload.total_distance).toBeGreaterThan(0)
        expect(payload.total_time).toBeCloseTo(payload.total_distance / 40, 9)
        expect(payload.created_by).toBe('user-1')
        expect(h.checkLimit).toHaveBeenCalledWith('route_optimizations')
    })

    it('adds the start as the last stop when return to starting point is ticked', async () => {
        await mountPage()
        await openModalWith('Mumbai', ['Pune'])
        const returnBox = (container as HTMLElement).querySelector('input[type="checkbox"]') as HTMLInputElement
        await act(async () => {
            returnBox.click()
            await new Promise((r) => setTimeout(r, 0))
        })
        await click(button(/Generate Best Route/))
        expect(text()).toContain('Return to: Mumbai')
        await click(button(/Save optimised route/))
        expect(h.create.mock.calls[0][0].destinations).toEqual(['Pune', 'Mumbai'])
    })

    it('keeps unknown destinations at the end, outside the km total, and says so', async () => {
        await mountPage()
        await openModalWith('Mumbai', ['Atlantis', 'Pune'])
        await click(button(/Generate Best Route/))
        expect(text()).toContain('Could not locate: Atlantis')

        await click(button(/Save optimised route/))
        const payload = h.create.mock.calls[0][0]
        expect(payload.destinations).toEqual(['Pune', 'Atlantis'])
    })

    it('reports an unknown starting point and does not offer to save', async () => {
        await mountPage()
        await openModalWith('Nowhere', ['Pune'])
        await click(button(/Generate Best Route/))
        expect(text()).toContain('Starting point not recognised')
        expect(button(/Save optimised route/)).toBeUndefined()
        expect(h.create).not.toHaveBeenCalled()
    })

    it('clears the preview when the form changes, so a stale order is never saved', async () => {
        await mountPage()
        await openModalWith('Mumbai', ['Delhi', 'Pune'])
        await click(button(/Generate Best Route/))
        expect(text()).toContain('Optimised order')

        await setValue(inputByPlaceholder('Destination 2'), 'Jaipur')
        expect(text()).not.toContain('Optimised order')
        expect(button(/Save optimised route/)).toBeUndefined()
    })

    it('stops before the preview when the subscription limit is reached', async () => {
        h.checkLimit.mockResolvedValue(false)
        await mountPage()
        await openModalWith('Mumbai', ['Pune'])
        await click(button(/Generate Best Route/))

        expect(h.showUpgradePrompt).toHaveBeenCalledWith('route optimizations')
        expect(text()).not.toContain('Optimised order')
        expect(h.create).not.toHaveBeenCalled()
    })

    it('does not save when the subscription limit is reached at save time', async () => {
        await mountPage()
        await openModalWith('Mumbai', ['Pune'])
        await click(button(/Generate Best Route/))
        h.checkLimit.mockResolvedValue(false)
        await click(button(/Save optimised route/))

        expect(h.showUpgradePrompt).toHaveBeenCalledWith('route optimizations')
        expect(h.create).not.toHaveBeenCalled()
    })

    it('shows a toast and keeps the preview when saving fails', async () => {
        h.create.mockRejectedValue(new Error('network'))
        await mountPage()
        await openModalWith('Mumbai', ['Pune'])
        await click(button(/Generate Best Route/))
        await click(button(/Save optimised route/))

        expect(h.toastError).toHaveBeenCalledWith('Failed to save route. Please try again.')
        expect(text()).toContain('Optimised order')
    })

    it('does not offer Generate until the start and at least one destination are filled', async () => {
        await mountPage()
        await click(button(/New Route/))
        expect(button(/Generate Best Route/)?.disabled).toBe(true)
    })
})
