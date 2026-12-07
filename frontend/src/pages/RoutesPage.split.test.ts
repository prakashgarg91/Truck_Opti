import { act } from 'react'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Split across trucks on the Routes page: opt-in, weights per stop, trucks from the fleet with a
// payload, one preview block per truck, unassigned stops with reasons, and one saved route per truck
// only after the user confirms. The subscription limit gates both steps, as for a single route.

const h = vi.hoisted(() => ({
    getAll: vi.fn(),
    create: vi.fn(),
    checkLimit: vi.fn(),
    showUpgradePrompt: vi.fn(),
    toastError: vi.fn(),
    listTrucks: vi.fn(),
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
vi.mock('../services/agencyLoadPlansApi', () => ({
    agencyLoadPlansApi: { listTrucks: h.listTrucks },
}))

import { MemoryRouter } from 'react-router-dom'
import RoutesPage from './RoutesPage'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const TRUCK_A = {
    id: 'truck-a',
    vehicle_type: 'tata_407',
    rc_number: 'MH12AB1234',
    payload_kg: 3000,
    is_available: true,
    maintenance_blocked: false,
}
const TRUCK_B = {
    id: 'truck-b',
    vehicle_type: 'Eicher 14ft',
    rc_number: 'DL01CD5678',
    payload_kg: 2000,
    is_available: true,
    maintenance_blocked: false,
}
const TRUCK_NO_PAYLOAD = {
    id: 'truck-c',
    vehicle_type: 'Tata Ace',
    rc_number: 'HR26EF9012',
    payload_kg: null,
    is_available: true,
    maintenance_blocked: false,
}

const ESTIMATE_LABEL = 'Estimated road distance (straight line x 1.3); live traffic and exact roads are not used'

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
    h.listTrucks.mockResolvedValue([TRUCK_A, TRUCK_B, TRUCK_NO_PAYLOAD])
})

afterEach(async () => {
    if (root) {
        await act(async () => root!.unmount())
        root = null
    }
    container?.remove()
    container = null
})

const el = () => container as HTMLElement
const text = () => el().textContent || ''
const button = (re: RegExp) =>
    Array.from(el().querySelectorAll('button')).find((b) => re.test(b.textContent || '')) as HTMLButtonElement | undefined
const inputByPlaceholder = (placeholder: string) =>
    el().querySelector(`input[placeholder="${placeholder}"]`) as HTMLInputElement | null
const checkboxByLabel = (re: RegExp) =>
    Array.from(el().querySelectorAll('label'))
        .find((l) => re.test(l.textContent || ''))
        ?.querySelector('input[type="checkbox"]') as HTMLInputElement | undefined
const weightInput = (index: number) => el().querySelector(`#route-weight-${index}`) as HTMLInputElement | null
const truckBlocks = () => Array.from(el().querySelectorAll('[data-testid="split-truck-route"]'))

async function setValue(input: HTMLInputElement | null, value: string) {
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
        input?.dispatchEvent(new Event('input', { bubbles: true }))
        await new Promise((r) => setTimeout(r, 0))
    })
}

async function click(target: HTMLElement | undefined | null) {
    await act(async () => {
        target?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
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

async function turnOnSplit(weights: string[]) {
    await click(checkboxByLabel(/Split across trucks/))
    await flush()
    for (let i = 0; i < weights.length; i++) await setValue(weightInput(i), weights[i])
}

describe('RoutesPage split across trucks', () => {
    it('is off by default and leaves the single-route flow unchanged', async () => {
        await mountPage()
        await openModalWith('Mumbai', ['Delhi', 'Pune'])

        expect(checkboxByLabel(/Split across trucks/)?.checked).toBe(false)
        expect(weightInput(0)).toBeNull()
        expect(h.listTrucks).not.toHaveBeenCalled()

        await click(button(/Generate Best Route/))
        expect(text()).toContain('Optimised order')
        expect(truckBlocks()).toHaveLength(0)

        await click(button(/Save optimised route/))
        expect(h.create).toHaveBeenCalledTimes(1)
        expect(h.create.mock.calls[0][0].destinations).toEqual(['Pune', 'Delhi'])
        expect(h.checkLimit).toHaveBeenCalledTimes(2)
    })

    it('shows one block per truck and saves one route per truck only on confirm', async () => {
        await mountPage()
        await openModalWith('Mumbai', ['Pune', 'Delhi'])
        await setValue(inputByPlaceholder('e.g. Mumbai to Pune Delivery'), 'Weekly run')
        await turnOnSplit(['2500', '1500'])

        expect(h.listTrucks).toHaveBeenCalledTimes(1)
        expect(text()).toContain('MH12AB1234 (tata_407)')
        // The truck with no payload is listed but not picked.
        expect(checkboxByLabel(/HR26EF9012/)?.checked).toBe(false)
        expect(checkboxByLabel(/MH12AB1234/)?.checked).toBe(true)

        await click(button(/Plan routes per truck/))
        expect(h.checkLimit).toHaveBeenCalledTimes(1)

        const blocks = truckBlocks()
        expect(blocks).toHaveLength(2)
        expect(blocks[0].textContent).toContain('MH12AB1234 (tata_407)')
        expect(blocks[0].textContent).toContain('Load: 2,500 kg of 3,000 kg')
        expect(blocks[0].querySelector('ol')?.textContent).toBe('Pune')
        expect(blocks[1].textContent).toContain('DL01CD5678 (Eicher 14ft)')
        expect(blocks[1].textContent).toContain('Load: 1,500 kg of 2,000 kg')
        expect(blocks[1].querySelector('ol')?.textContent).toBe('Delhi')
        for (const block of blocks) expect(block.textContent).toContain(ESTIMATE_LABEL)
        expect(h.create).not.toHaveBeenCalled()

        await click(button(/Save 2 routes/))
        expect(h.checkLimit).toHaveBeenCalledTimes(2)
        expect(h.create).toHaveBeenCalledTimes(2)
        const [first, second] = h.create.mock.calls.map((c) => c[0])
        expect(first.name).toBe('Weekly run - MH12AB1234 (tata_407)')
        expect(first.destinations).toEqual(['Pune'])
        expect(first.start_location).toBe('Mumbai')
        // BOOK-28: priced from the rate card of the truck's type (Tata 407: Rs 18/km), tolls and fuel not split out.
        expect(first.vehicle_type).toBe('tata_407')
        expect(first.cost_rate_per_km).toBe(18)
        expect(first.total_cost).toBe(Math.round(first.total_distance * 18))
        expect(first.fuel_cost).toBeNull()
        expect(first.toll_cost).toBeNull()
        expect(first.created_by).toBe('user-1')
        expect(second.name).toBe('Weekly run - DL01CD5678 (Eicher 14ft)')
        expect(second.destinations).toEqual(['Delhi'])
        // A truck whose type is not a catalog code has no rate card: the route is saved unpriced, never at a made-up rate.
        expect(second.total_cost).toBeNull()
        expect(second.vehicle_type).toBeNull()
        expect(second.cost_rate_per_km).toBeNull()
        // The modal closes after saving.
        expect(truckBlocks()).toHaveLength(0)
    })

    it('locks the form while routes are saving, so a failed save still remembers the trucks already saved', async () => {
        await mountPage()
        await openModalWith('Mumbai', ['Pune', 'Delhi'])
        await turnOnSplit(['2500', '1500'])
        await click(button(/Plan routes per truck/))

        let failSecond: (e: Error) => void = () => {}
        h.create
            .mockResolvedValueOnce({ id: 'r1' })
            .mockImplementationOnce(() => new Promise((_, reject) => { failSecond = reject }))
        await click(button(/Save 2 routes/))

        // Second save in flight: every field and the close buttons are disabled.
        expect(inputByPlaceholder('Destination 1')?.matches(':disabled')).toBe(true)
        expect(weightInput(0)?.matches(':disabled')).toBe(true)
        expect((el().querySelector('button[aria-label="Close route dialog"]') as HTMLButtonElement).disabled).toBe(true)

        await act(async () => {
            failSecond(new Error('network'))
            await new Promise((r) => setTimeout(r, 0))
        })
        await flush()

        expect(inputByPlaceholder('Destination 1')?.matches(':disabled')).toBe(false)
        h.create.mockResolvedValue({ id: 'r2' })
        await click(button(/Save 1 route/))
        expect(h.create).toHaveBeenCalledTimes(3)
        expect(h.create.mock.calls[2][0].name).toContain('DL01CD5678')
    })

    it('lists a stop that is too heavy for every truck as unassigned, with its reason', async () => {
        await mountPage()
        await openModalWith('Mumbai', ['Pune', 'Delhi'])
        await turnOnSplit(['1000', '5000'])
        await click(button(/Plan routes per truck/))

        expect(truckBlocks()).toHaveLength(1)
        const unassigned = el().querySelector('[data-testid="split-unassigned"]')?.textContent || ''
        expect(unassigned).toContain('Delhi (5,000 kg)')
        expect(unassigned).toContain('more than the largest truck (3,000 kg)')
        expect(text()).toContain('these stops are not saved')

        await click(button(/Save 1 route/))
        expect(h.create).toHaveBeenCalledTimes(1)
        expect(h.create.mock.calls[0][0].destinations).toEqual(['Pune'])
    })

    it('lists a picked truck with no payload as not used, with its reason', async () => {
        await mountPage()
        await openModalWith('Mumbai', ['Pune'])
        await turnOnSplit(['500'])
        await click(checkboxByLabel(/HR26EF9012/))
        await click(button(/Plan routes per truck/))

        const ignored = el().querySelector('[data-testid="split-ignored-trucks"]')?.textContent || ''
        expect(ignored).toContain('HR26EF9012 (Tata Ace): no valid rated capacity recorded')
        expect(ignored).toContain('DL01CD5678 (Eicher 14ft): not needed for these stops')
    })

    it('explains when no truck has a payload and keeps planning disabled', async () => {
        h.listTrucks.mockResolvedValue([TRUCK_NO_PAYLOAD])
        await mountPage()
        await openModalWith('Mumbai', ['Pune'])
        await turnOnSplit(['500'])

        expect(text()).toContain('None of your trucks has a payload (kg) recorded')
        expect(button(/Plan routes per truck/)?.disabled).toBe(true)
        expect(h.checkLimit).not.toHaveBeenCalled()
    })

    it('does not save when the subscription limit is reached at confirm', async () => {
        await mountPage()
        await openModalWith('Mumbai', ['Pune', 'Delhi'])
        await turnOnSplit(['2500', '1500'])
        await click(button(/Plan routes per truck/))
        expect(truckBlocks()).toHaveLength(2)

        h.checkLimit.mockResolvedValue(false)
        await click(button(/Save 2 routes/))
        expect(h.showUpgradePrompt).toHaveBeenCalledWith('route optimizations')
        expect(h.create).not.toHaveBeenCalled()
    })
})
