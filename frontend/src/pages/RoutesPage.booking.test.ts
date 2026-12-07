import { act } from 'react'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// BOOK-28 on the Routes page: a route is priced from the rate card of the chosen truck type (no fixed Rs 12 + 1.5
// per km), and a saved route can be booked, which opens the booking form with the route.

const h = vi.hoisted(() => ({
    getAll: vi.fn(),
    create: vi.fn(),
    checkLimit: vi.fn(),
    showUpgradePrompt: vi.fn(),
    navigate: vi.fn(),
    role: 'user' as string,
}))

vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }))
vi.mock('../utils/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('../stores/languageStore', () => ({ useLanguageStore: () => ({ language: 'en' }) }))
vi.mock('../stores/authStore', () => ({ useAuthStore: () => ({ user: { id: 'user-1', role: h.role } }) }))
vi.mock('../hooks/useSubscription', () => ({
    useSubscription: () => ({ checkLimit: h.checkLimit, showUpgradePrompt: h.showUpgradePrompt }),
}))
vi.mock('../components/MapViewWrapper', () => ({ default: () => null }))
vi.mock('../services/supabaseApi', () => ({
    routesSupabaseApi: { getAll: h.getAll, create: h.create },
}))
vi.mock('react-router-dom', async (importOriginal) => ({
    ...(await importOriginal<typeof import('react-router-dom')>()),
    useNavigate: () => h.navigate,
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

async function mountPage(): Promise<void> {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(createElement(MemoryRouter, null, createElement(RoutesPage)))
        await new Promise((r) => setTimeout(r, 0))
    })
    await flush()
}

beforeEach(() => {
    vi.clearAllMocks()
    h.role = 'user'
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

async function choose(select: HTMLSelectElement | null, value: string) {
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(select, value)
        select?.dispatchEvent(new Event('change', { bubbles: true }))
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

const savedRoute = {
    id: 'route-1',
    name: 'Weekly run',
    start_location: 'Delhi',
    destinations: ['Jaipur', 'Agra'],
    total_distance: '512.00',
    total_time: 12.8,
    total_cost: '9216.00',
    toll_cost: null,
    fuel_cost: null,
    status: 'planned',
    vehicle_type: 'tata_407',
    cost_rate_per_km: '18.00',
}

describe('RoutesPage rate-card cost and booking (BOOK-28)', () => {
    it('prices the route at the rate card of the chosen truck type and saves the basis', async () => {
        await mountPage()
        await click(button(/New Route/))
        await setValue(inputByPlaceholder('City or PIN code, e.g. Okhla 110020'), 'Mumbai')
        await setValue(inputByPlaceholder('Destination 1'), 'Pune')
        await choose((container as HTMLElement).querySelector('#route-vehicle-type'), 'tata_ace')
        await click(button(/Generate Best Route/))
        expect(text()).toContain('Estimated cost:')

        await click(button(/Save optimised route/))
        const payload = h.create.mock.calls[0][0]
        expect(payload.vehicle_type).toBe('tata_ace')
        expect(payload.cost_rate_per_km).toBe(12)
        expect(payload.total_cost).toBe(Math.round(payload.total_distance * 12))
        expect(payload.fuel_cost).toBeNull()
        expect(payload.toll_cost).toBeNull()
    })

    it('shows the saved rate and books the route through the booking form', async () => {
        h.getAll.mockResolvedValue([savedRoute])
        await mountPage()
        expect(text()).toContain('/km rate card')

        await click(button(/Book this route/))
        expect(h.navigate).toHaveBeenCalledWith('/booking/new', {
            state: {
                fromRoute: {
                    routeId: 'route-1',
                    routeName: 'Weekly run',
                    origin: 'Delhi',
                    destination: 'Agra',
                    via: ['Jaipur'],
                    vehicleType: 'tata_407',
                    km: 512,
                },
            },
        })
    })

    it('shows an old route without a rate as it was, and an unpriced one as not priced', async () => {
        h.getAll.mockResolvedValue([
            { ...savedRoute, id: 'old', name: 'Old', total_cost: 6912, vehicle_type: null, cost_rate_per_km: null },
            { ...savedRoute, id: 'none', name: 'None', total_cost: null, vehicle_type: null, cost_rate_per_km: null },
        ])
        await mountPage()
        expect(text()).toContain('6,912')
        expect(text()).toContain('Not priced')
    })

    it('agency accounts, which do not use the customer booking form, get no Book button', async () => {
        h.role = 'agency'
        h.getAll.mockResolvedValue([savedRoute])
        await mountPage()
        expect(button(/Book this route/)).toBeUndefined()
    })
})
