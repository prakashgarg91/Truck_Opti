import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import toast from 'react-hot-toast'

// PackingPage truck list resilience (2026-11-18): loading is announced, a
// failed truck load shows an inline alert with Retry (not an empty list), and
// an account with no trucks gets an explicit empty message.

const h = vi.hoisted(() => ({
    getAll: vi.fn(),
    cartons: vi.fn(),
    createJob: vi.fn(),
    addJobItems: vi.fn(),
}))

vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn(), loading: vi.fn(), dismiss: vi.fn() } }))
vi.mock('../utils/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn() } }))
vi.mock('../components/TruckViewer', () => ({ default: () => null }))
vi.mock('../services/supabaseApi', () => {
    // Every other API method resolves to an empty list; only trucks are driven by the test.
    const passive = () => new Proxy({}, { get: () => vi.fn(async () => []) })
    return {
        trucksSupabaseApi: { getAll: h.getAll },
        packingJobsSupabaseApi: { createJob: h.createJob, addJobItems: h.addJobItems },
        shipmentsSupabaseApi: passive(),
        customersSupabaseApi: passive(),
        notificationsSupabaseApi: passive(),
        saleOrdersSupabaseApi: passive(),
    }
})
vi.mock('../services/cartonsApi', () => ({ cartonsApi: { getAll: h.cartons } }))
vi.mock('../hooks/usePackingWorker', () => ({
    usePackingWorker: () => ({
        runPacking: vi.fn(),
        runRecommendation: vi.fn(),
        isSupported: false,
        terminate: vi.fn(),
    }),
}))
vi.mock('../hooks/useSubscription', () => ({
    useSubscription: () => ({ isExpired: false, checkLimit: vi.fn(() => true), showUpgradePrompt: vi.fn() }),
}))
vi.mock('../stores/authStore', () => ({
    useAuthStore: () => ({ user: { id: 'user-1', role: 'user' } }),
}))

import PackingPage from './PackingPage'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const truckRow = {
    id: 'truck-1',
    name: 'Tata Ace 7.5ft',
    length: 228,
    width: 152,
    height: 152,
    capacity: 750,
    cost_per_km: 12,
    available: 1,
}

let root: Root | null = null
let container: HTMLElement | null = null

async function flush() {
    for (let i = 0; i < 20; i++) await Promise.resolve()
}

async function mountPage() {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(createElement(MemoryRouter, null, createElement(PackingPage)))
        await flush()
    })
    // The truck picker is only rendered in manual mode; the default is smart.
    const manual = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Manual')
    if (manual) {
        await act(async () => {
            manual.click()
            await flush()
        })
    }
    for (let i = 0; i < 10 && container.textContent?.includes('Loading trucks'); i++) {
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 0))
        })
    }
    return container
}

const q = (sel: string) => (container as HTMLElement).querySelector(sel)
const text = () => (container as HTMLElement).textContent || ''

afterEach(async () => {
    if (root) {
        await act(async () => root!.unmount())
        root = null
    }
    container?.remove()
    container = null
})

describe('PackingPage truck list states', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        h.getAll.mockResolvedValue([truckRow])
        h.cartons.mockResolvedValue([])
    })

    it('announces the truck loading state while the fleet is fetched', async () => {
        h.getAll.mockReturnValue(new Promise(() => {}))
        await mountPage()
        const status = q('[role="status"][aria-label="Loading trucks"]')
        expect(status).not.toBeNull()
        expect(q('[role="alert"]')).toBeNull()
    })

    it('a failed truck load shows an inline alert with Retry instead of an empty list', async () => {
        h.getAll.mockRejectedValueOnce(new Error('network down'))
        await mountPage()
        expect(q('[role="alert"]')?.textContent).toContain('Could not load trucks.')
        expect(text()).not.toContain('No trucks available')
        expect(text()).not.toContain('Tata Ace 7.5ft')
    })

    it('Retry refetches the trucks and lists them on success', async () => {
        h.getAll.mockRejectedValueOnce(new Error('network down'))
        await mountPage()
        const retry = Array.from((container as HTMLElement).querySelectorAll('button')).find(
            (b) => b.textContent?.trim() === 'Retry',
        ) as HTMLElement
        expect(retry.className).toContain('min-h-[44px]')
        await act(async () => {
            retry.click()
            await flush()
        })
        for (let i = 0; i < 10 && !text().includes('Tata Ace 7.5ft'); i++) {
            await act(async () => {
                await new Promise((resolve) => setTimeout(resolve, 0))
            })
        }
        expect(h.getAll).toHaveBeenCalledTimes(2)
        expect(q('[role="alert"]')).toBeNull()
        expect(text()).toContain('Tata Ace 7.5ft')
    })

    it('an account with no usable trucks sees an explicit empty message', async () => {
        h.getAll.mockResolvedValue([])
        await mountPage()
        expect(text()).toContain('No trucks available')
        expect(q('[role="alert"]')).toBeNull()
    })
})

describe('PackingPage add from carton type (BOOK-13)', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        h.getAll.mockResolvedValue([truckRow])
        h.cartons.mockResolvedValue([
            { id: 'c-own', name: 'Fan carton', length: 60, width: 55, height: 20, weight: 7.5, fragile: true, stackable: false, created_by: 'user-1' },
        ])
    })

    async function openItemForm() {
        const c = await mountPage()
        const add = Array.from(c.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Add Item') as HTMLElement
        await act(async () => {
            add.click()
            await flush()
        })
        return c
    }

    it('fills the item form from a saved carton type', async () => {
        const c = await openItemForm()
        const picker = c.querySelector('select[aria-label="Add from carton type"]') as HTMLSelectElement
        expect(picker).not.toBeNull()
        expect(picker.textContent).toContain('Fan carton')
        await act(async () => {
            const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!
            setter.call(picker, 'c-own')
            picker.dispatchEvent(new Event('change', { bubbles: true }))
            await flush()
        })
        const val = (label: string) => (c.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement).value
        expect(val('Item')).toBe('Fan carton')
        expect(val('L (cm)')).toBe('60')
        expect(val('W (cm)')).toBe('55')
        expect(val('H (cm)')).toBe('20')
        expect(val('Wt (kg)')).toBe('7.5')
        expect(val('Qty')).toBe('1')
    })

    it('hides the picker when there are no carton types or they fail to load', async () => {
        h.cartons.mockRejectedValue(new Error('offline'))
        const c = await openItemForm()
        expect(c.querySelector('select[aria-label="Add from carton type"]')).toBeNull()
        expect(c.querySelector('input[aria-label="Item"]')).not.toBeNull()
    })
})

// BOOK-9, BOOK-24, BOOK-14: Book on Packing opens /booking/new with the packed load filled in (one booking path),
// counts only the packed items, and the cost estimate uses the route when both cities are known.
describe('PackingPage booking hand-off', () => {
    const tata407Row = { id: 'truck-407', name: 'Tata 407', length: 4, width: 1.8, height: 1.8, capacity: 2500, cost_per_km: 18, available: 1 }
    const items = [
        { id: 'i1', name: 'Carton', length: 50, width: 40, height: 30, weight: 20, quantity: 3, fragile: false, stackable: true },
        // too tall for the truck: never packed
        { id: 'i2', name: 'Pole', length: 50, width: 50, height: 500, weight: 100, quantity: 1, fragile: false, stackable: true },
    ]
    function BookingProbe() {
        const location = useLocation()
        return createElement('div', { 'data-testid': 'booking-probe', 'data-state': JSON.stringify(location.state ?? null) }, 'booking page')
    }
    function seenState(): unknown {
        const probe = container?.querySelector('[data-testid="booking-probe"]')
        return probe ? JSON.parse(probe.getAttribute('data-state') ?? 'null') : null
    }

    async function mountWithItems() {
        container = document.createElement('div')
        document.body.appendChild(container)
        root = createRoot(container)
        await act(async () => {
            root!.render(
                createElement(
                    MemoryRouter,
                    { initialEntries: [{ pathname: '/packing', state: { saleOrderItems: items } }] },
                    createElement(
                        Routes,
                        null,
                        createElement(Route, { path: '/packing', element: createElement(PackingPage) }),
                        createElement(Route, { path: '/booking/new', element: createElement(BookingProbe) }),
                    ),
                ),
            )
            await flush()
        })
        for (let i = 0; i < 10 && container.textContent?.includes('Loading trucks'); i++) {
            await act(async () => {
                await new Promise((resolve) => setTimeout(resolve, 0))
            })
        }
    }

    const button = (re: RegExp) =>
        Array.from((container as HTMLElement).querySelectorAll('button')).find((b) => re.test(b.textContent?.trim() ?? '')) as HTMLElement | undefined

    async function click(el: HTMLElement) {
        await act(async () => {
            el.click()
            await flush()
        })
    }

    async function type(el: HTMLInputElement, value: string) {
        await act(async () => {
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
            setter.call(el, value)
            el.dispatchEvent(new Event('input', { bubbles: true }))
            await flush()
        })
    }

    beforeEach(() => {
        vi.clearAllMocks()
        h.getAll.mockResolvedValue([tata407Row])
        h.cartons.mockResolvedValue([])
    })

    it('Book opens the booking form with the truck type, packed weight and route, and creates no shipment itself', async () => {
        await mountWithItems()
        await click(button(/^Find Best Truck$/)!)
        expect(text()).not.toContain('Est. cost per 100 km')
        expect(text()).toContain('Add both cities to estimate')
        await type(q('#packing-route-from') as HTMLInputElement, 'Delhi')
        await type(q('#packing-route-to') as HTMLInputElement, 'Jaipur')
        expect(text()).toMatch(/Est\. cost \(\d+ km\)/)
        await click(button(/^Book Tata 407$/)!)
        expect(q('[data-testid="booking-probe"]')).not.toBeNull()
        const draft = (seenState() as { fromPacking: Record<string, unknown> }).fromPacking
        expect(draft.vehicleType).toBe('tata_407')
        expect(draft.weightKg).toBe(60) // the three cartons; the pole did not fit
        expect(draft.unfitCount).toBe(1)
        expect(draft.origin).toBe('Delhi')
        expect(draft.destination).toBe('Jaipur')
    })
})

// Save Job keeps the job when its items fail; the next Save adds the items to that same job.
describe('PackingPage save job retry and route cost', () => {
    const tata407Row = { id: 'truck-407', name: 'Tata 407', length: 4, width: 1.8, height: 1.8, capacity: 2500, cost_per_km: 18, available: 1 }
    const items = [
        { id: 'i1', name: 'Carton', length: 50, width: 40, height: 30, weight: 20, quantity: 3, fragile: false, stackable: true },
    ]

    async function mountWithItems() {
        container = document.createElement('div')
        document.body.appendChild(container)
        root = createRoot(container)
        await act(async () => {
            root!.render(
                createElement(
                    MemoryRouter,
                    { initialEntries: [{ pathname: '/packing', state: { saleOrderItems: items } }] },
                    createElement(PackingPage),
                ),
            )
            await flush()
        })
        for (let i = 0; i < 10 && container.textContent?.includes('Loading trucks'); i++) {
            await act(async () => {
                await new Promise((resolve) => setTimeout(resolve, 0))
            })
        }
    }

    const button = (re: RegExp) =>
        Array.from((container as HTMLElement).querySelectorAll('button')).find((b) => re.test(b.textContent?.trim() ?? '')) as HTMLElement | undefined

    async function click(el: HTMLElement) {
        await act(async () => {
            el.click()
            await flush()
        })
    }

    async function type(el: HTMLInputElement, value: string) {
        await act(async () => {
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
            setter.call(el, value)
            el.dispatchEvent(new Event('input', { bubbles: true }))
            await flush()
        })
    }

    beforeEach(() => {
        vi.clearAllMocks()
        h.getAll.mockResolvedValue([tata407Row])
        h.cartons.mockResolvedValue([])
        h.createJob.mockResolvedValue({ id: 'job-1' })
        h.addJobItems.mockResolvedValue([])
    })

    it('keeps the job when its items fail, says so, and the next Save adds the items to that same job', async () => {
        h.addJobItems.mockRejectedValueOnce(new Error('db down'))
        await mountWithItems()
        await click(button(/^Find Best Truck$/)!)
        await click(button(/^Save Job$/)!)
        expect(h.createJob).toHaveBeenCalledTimes(1)
        expect(toast.error).toHaveBeenLastCalledWith(expect.stringContaining('Job was created, but its items were not saved'))
        expect(text()).toContain('Carton')

        await click(button(/^Save Job$/)!)
        expect(h.createJob).toHaveBeenCalledTimes(1)
        expect(h.addJobItems).toHaveBeenCalledTimes(2)
        expect(h.addJobItems.mock.calls[1][0][0].job_id).toBe('job-1')
        expect(toast.success).toHaveBeenCalledWith('Packing job saved successfully!')
    })

    it('hides the per-100 km cost until both cities are entered', async () => {
        await mountWithItems()
        await click(button(/^Find Best Truck$/)!)
        expect(text()).not.toContain('Est. cost per 100 km')
        await type(q('#packing-route-from') as HTMLInputElement, 'Delhi')
        expect(text()).not.toContain('Est. cost per 100 km')
        await type(q('#packing-route-to') as HTMLInputElement, 'Jaipur')
        expect(text()).toMatch(/Est\. cost \(\d+ km\)/)
    })
})
