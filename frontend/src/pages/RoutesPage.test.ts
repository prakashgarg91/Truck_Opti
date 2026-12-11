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
    listTrucks: vi.fn(),
}))
vi.mock('../services/agencyLoadPlansApi', () => ({
    agencyLoadPlansApi: { listTrucks: h.listTrucks },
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

import { MemoryRouter } from 'react-router-dom'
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
        root!.render(createElement(MemoryRouter, null, createElement(RoutesPage)))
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
    await setValue(inputByPlaceholder('City or PIN code, e.g. Okhla 110020'), start)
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

    it('places stops by their PIN code and credits the source', async () => {
        await mountPage()
        await openModalWith('New Delhi GPO 110001', ['Rohini 110085', 'Okhla 110020'])
        for (let i = 0; i < 20 && !(container as HTMLElement).querySelector('[data-testid="pincode-credit"]'); i++) {
            await flush()
        }
        expect(text()).toContain('PIN code locations: GeoNames')
        await click(button(/Generate Best Route/))
        expect(text()).toContain('Optimised order')
        expect(text()).not.toContain('Could not locate')
        expect(text()).not.toContain('Starting point not recognised')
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

// Road routing: when VITE_ROUTING_BASE_URL is set, distances come from the routing server. Any failure
// falls back to the straight-line estimate and the preview says which source was used.

const ROAD_LABEL = 'Road distance from your routing server'

/** Mumbai, then Pune and Delhi. The road matrix puts Delhi first; the straight line keeps the typed order. */
const ROAD_TABLE = {
    code: 'Ok',
    distances: [
        [0, 1000000, 100000],
        [1000000, 0, 50000],
        [100000, 50000, 0],
    ],
    durations: [
        [0, 72000, 7200],
        [72000, 0, 3600],
        [7200, 3600, 0],
    ],
}

function optimisedItems(): string[] {
    return Array.from((container as HTMLElement).querySelectorAll('ol li')).map((li) => li.textContent || '')
}

describe('RoutesPage road routing', () => {
    const fetchMock = vi.fn()

    beforeEach(() => {
        fetchMock.mockReset()
        vi.stubGlobal('fetch', fetchMock)
    })

    afterEach(() => {
        vi.unstubAllGlobals()
        vi.unstubAllEnvs()
    })

    it('uses the road order and labels it when the routing server answers', async () => {
        vi.stubEnv('VITE_ROUTING_BASE_URL', 'https://routing.example.com')
        fetchMock.mockResolvedValue(new Response(JSON.stringify(ROAD_TABLE), { status: 200 }))
        await mountPage()
        await openModalWith('Mumbai', ['Pune', 'Delhi'])
        await click(button(/Generate Best Route/))

        expect(fetchMock).toHaveBeenCalledTimes(1)
        expect(String(fetchMock.mock.calls[0][0])).toMatch(/^https:\/\/routing\.example\.com\/table\/v1\/driving\//)
        expect(optimisedItems()).toEqual(['Delhi', 'Pune'])
        expect(text()).toContain(ROAD_LABEL)
        expect(text()).not.toContain(ESTIMATE_LABEL)
        expect(h.create).not.toHaveBeenCalled()
    })

    it('falls back silently to the straight-line estimate when the server fails', async () => {
        vi.stubEnv('VITE_ROUTING_BASE_URL', 'https://routing.example.com')
        fetchMock.mockResolvedValue(new Response('down', { status: 503 }))
        await mountPage()
        await openModalWith('Mumbai', ['Pune', 'Delhi'])
        await click(button(/Generate Best Route/))

        expect(optimisedItems()).toEqual(['Pune', 'Delhi'])
        expect(text()).toContain(ESTIMATE_LABEL)
        expect(text()).not.toContain(ROAD_LABEL)
        expect(h.toastError).not.toHaveBeenCalled()
    })

    it('falls back to the estimate when the request is refused by the network', async () => {
        vi.stubEnv('VITE_ROUTING_BASE_URL', 'https://routing.example.com')
        fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
        await mountPage()
        await openModalWith('Mumbai', ['Pune', 'Delhi'])
        await click(button(/Generate Best Route/))

        expect(optimisedItems()).toEqual(['Pune', 'Delhi'])
        expect(text()).toContain(ESTIMATE_LABEL)
    })

    it('never sends a request when VITE_ROUTING_BASE_URL is not set', async () => {
        vi.stubEnv('VITE_ROUTING_BASE_URL', '')
        await mountPage()
        await openModalWith('Mumbai', ['Pune', 'Delhi'])
        await click(button(/Generate Best Route/))

        expect(fetchMock).not.toHaveBeenCalled()
        expect(text()).toContain(ESTIMATE_LABEL)
    })

    it('never sends a request for an insecure non-localhost URL', async () => {
        vi.stubEnv('VITE_ROUTING_BASE_URL', 'http://routing.example.com')
        await mountPage()
        await openModalWith('Mumbai', ['Pune', 'Delhi'])
        await click(button(/Generate Best Route/))

        expect(fetchMock).not.toHaveBeenCalled()
        expect(text()).toContain(ESTIMATE_LABEL)
    })

    it('shows the loading state while the road request is in flight', async () => {
        vi.stubEnv('VITE_ROUTING_BASE_URL', 'https://routing.example.com')
        let answer: (r: Response) => void = () => {}
        fetchMock.mockReturnValue(new Promise<Response>((resolve) => (answer = resolve)))
        await mountPage()
        await openModalWith('Mumbai', ['Pune', 'Delhi'])
        await click(button(/Generate Best Route/))

        expect(text()).toContain('Optimizing...')
        expect(text()).not.toContain('Optimised order')

        await act(async () => {
            answer(new Response(JSON.stringify(ROAD_TABLE), { status: 200 }))
        })
        await flush()
        expect(text()).toContain('Optimised order')
        expect(text()).toContain(ROAD_LABEL)
    })

    it('drops a road result that arrives after the form changed', async () => {
        vi.stubEnv('VITE_ROUTING_BASE_URL', 'https://routing.example.com')
        let answer: (r: Response) => void = () => {}
        fetchMock.mockReturnValue(new Promise<Response>((resolve) => (answer = resolve)))
        await mountPage()
        await openModalWith('Mumbai', ['Pune', 'Delhi'])
        await click(button(/Generate Best Route/))

        await setValue(inputByPlaceholder('Destination 1'), 'Jaipur')
        await act(async () => {
            answer(new Response(JSON.stringify(ROAD_TABLE), { status: 200 }))
        })
        await flush()

        expect(text()).not.toContain('Optimised order')
        expect(button(/Save optimised route/)).toBeUndefined()
    })
})

describe('RoutesPage saving', () => {
    it('names an unnamed optimised route after its last stop and never writes undefined', async () => {
        await mountPage()
        await openModalWith('Mumbai', ['Delhi', 'Pune'])
        await click(button(/Generate Best Route/))
        await click(button(/Save optimised route/))

        const name = h.create.mock.calls[0][0].name
        expect(name).toBe('Route to Delhi')
        expect(name).not.toContain('undefined')
    })

    it('unlocks the split form after a failed save and names the truck whose route was not saved', async () => {
        h.listTrucks.mockResolvedValue([
            { id: 't1', rc_number: 'MH-01', payload_kg: 1000, is_available: true, maintenance_blocked: false },
            { id: 't2', rc_number: 'MH-02', payload_kg: 1000, is_available: true, maintenance_blocked: false },
        ])
        h.create.mockResolvedValueOnce({ id: 'first' }).mockRejectedValueOnce(new Error('network'))
        await mountPage()
        await openModalWith('Mumbai', ['Pune', 'Delhi'])
        const splitBox = (container as HTMLElement).querySelector('input[aria-describedby="route-split-help"]') as HTMLInputElement
        await act(async () => {
            splitBox.click()
            await new Promise((r) => setTimeout(r, 0))
        })
        await flush()
        await setValue((container as HTMLElement).querySelector('#route-weight-0') as HTMLInputElement, '800')
        await setValue((container as HTMLElement).querySelector('#route-weight-1') as HTMLInputElement, '800')
        await click(button(/Plan routes per truck/))
        await click(button(/Save 2 routes/))

        expect(h.create).toHaveBeenCalledTimes(2)
        expect(String(h.toastError.mock.calls[0][0])).toMatch(/^Saved 1 of 2 routes\. Could not save the route for MH-0[12]\./)
        expect((container as HTMLElement).querySelector('fieldset[disabled]')).toBeNull()
        expect(button(/Save 1 route/)?.disabled).toBe(false)
    })
})
