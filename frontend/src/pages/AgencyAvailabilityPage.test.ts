import { act } from 'react'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Truck availability board: initial classification (states from classifyTrucks
// against the busy set from the agency jobs board), summary tiles, the state
// filter, the 60 s auto-refresh (running, paused while hidden, cleared on
// unmount) and the load states (loading, denied, error with retry, empty).

const h = vi.hoisted(() => ({
    getAssignableDrivers: vi.fn(),
    list: vi.fn(),
    listVehicles: vi.fn(),
    listFuelLogs: vi.fn(),
    authState: { user: { id: 'agency-user-1' } },
}))

vi.mock('../utils/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('../stores/authStore', () => ({
    useAuthStore: () => h.authState,
}))
vi.mock('../services/agencyPortalApi', () => ({
    agencyJobsApi: {
        getAssignableDrivers: h.getAssignableDrivers,
        list: h.list,
    },
    agencyFleetApi: { listVehicles: h.listVehicles },
}))
vi.mock('../services/agencyFleetCareApi', () => ({ agencyFleetCareApi: { listFuelLogs: h.listFuelLogs } }))

import AgencyAvailabilityPage from './AgencyAvailabilityPage'
import { UserFacingError } from '../utils/userFacingError'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

// Doc dates must sit a safe distance from the real clock so the classification
// never flips with the seasons: far past is always expired, +15 days is always
// inside the 30-day warning window.
function plusDays(days: number): string {
    return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)
}
function plusHours(hours: number): string {
    return new Date(Date.now() + hours * 3_600_000).toISOString()
}
function minusHours(hours: number): string {
    return new Date(Date.now() - hours * 3_600_000).toISOString()
}

type Row = Record<string, unknown>

const truck = (over: Row = {}): Row => ({
    id: 't-available',
    vehicle_type: 'eicher_14ft',
    rc_number: 'RC-123',
    driver_id: 'driver-1',
    drivers: { id: 'driver-1', full_name: 'Ravi Kumar', phone: '9876543210', rating: 4.9 },
    payload_kg: 7500,
    is_available: true,
    maintenance_blocked: false,
    maintenance_blocked_until: null,
    insurance_expiry: '2099-01-01',
    fitness_expiry: null,
    permit_expiry: null,
    puc_expiry: plusDays(15),
    reserved_windows: [],
    ...over,
})

const TRUCKS: Row[] = [
    truck(),
    truck({
        id: 't-busy',
        rc_number: 'RC-456',
        vehicle_type: 'tata_407',
        driver_id: 'driver-2',
        drivers: { id: 'driver-2', full_name: 'Meena Singh', phone: '9812345678', rating: 4.5 },
        payload_kg: 4000,
        puc_expiry: null,
    }),
    truck({
        id: 't-reserved',
        rc_number: 'RC-789',
        driver_id: 'driver-3',
        drivers: { id: 'driver-3', full_name: 'Arun Verma', phone: '9800000000', rating: 4.1 },
        payload_kg: 9000,
        puc_expiry: null,
        reserved_windows: [{ start: minusHours(1), end: plusHours(2) }],
    }),
    truck({
        id: 't-blocked',
        rc_number: 'RC-000',
        driver_id: 'driver-4',
        drivers: { id: 'driver-4', full_name: 'Sana Ali', phone: '9700000000', rating: 4.0 },
        payload_kg: 5000,
        insurance_expiry: '2020-01-01',
        puc_expiry: null,
    }),
    truck({
        id: 't-maintenance',
        rc_number: 'RC-111',
        driver_id: 'driver-5',
        drivers: { id: 'driver-5', full_name: 'Deep Rao', phone: '9600000000', rating: 3.9 },
        payload_kg: 3000,
        maintenance_blocked: true,
        puc_expiry: null,
    }),
]

// Same source the AgencyJobsPage board reads; busyTruckIds only needs
// id / status / driver_id. driver-2 runs an in_transit job, so t-busy is on job.
const JOBS: Row[] = [
    { id: 'job-2', shipment_id: 'ship-2', status: 'in_transit', driver_id: 'driver-2' },
    { id: 'job-3', shipment_id: 'ship-3', status: 'delivered', driver_id: 'driver-3' },
]

let root: Root | null = null
let container: HTMLElement | null = null

async function mountPage(): Promise<HTMLElement> {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(createElement(AgencyAvailabilityPage))
        await new Promise((r) => setTimeout(r, 0))
    })
    return container
}

/** Mount under fake timers (Date included) so the 60 s tick can be advanced. */
async function mountPageWithFakeTimers(): Promise<HTMLElement> {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(createElement(AgencyAvailabilityPage))
        await vi.advanceTimersByTimeAsync(0)
    })
    return container
}

beforeEach(() => {
    vi.clearAllMocks()
    h.getAssignableDrivers.mockResolvedValue(TRUCKS)
    h.list.mockResolvedValue(JOBS)
    h.listVehicles.mockResolvedValue([])
    h.listFuelLogs.mockResolvedValue([])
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
    Array.from((container as HTMLElement).querySelectorAll('button')).find((b) => re.test(b.textContent || '')) as HTMLButtonElement | undefined

async function click(b: Element | null | undefined) {
    await act(async () => {
        b!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        await new Promise((r) => setTimeout(r, 0))
    })
}

describe('AgencyAvailabilityPage', () => {
    it('classifies every assignable truck and summarises it in tiles', async () => {
        await mountPage()
        expect(h.getAssignableDrivers).toHaveBeenCalledTimes(1)
        expect(h.list).toHaveBeenCalledTimes(1)
        // Five trucks, one row each.
        for (const id of ['t-available', 't-busy', 't-reserved', 't-blocked', 't-maintenance']) {
            expect(q(`[data-testid="availability-row-${id}"]`)).not.toBeNull()
        }
        // States come from classifyTrucks, reasons included.
        expect(q('[data-testid="availability-row-t-available"]')!.textContent).toContain('Available')
        expect(q('[data-testid="availability-row-t-available"]')!.textContent).toContain('Ready for dispatch')
        expect(q('[data-testid="availability-row-t-busy"]')!.textContent).toContain('On job')
        expect(q('[data-testid="availability-row-t-reserved"]')!.textContent).toContain('Reserved until')
        expect(q('[data-testid="availability-row-t-blocked"]')!.textContent).toContain('Blocked')
        expect(q('[data-testid="availability-row-t-blocked"]')!.textContent).toContain('Insurance expired 2020-01-01')
        expect(q('[data-testid="availability-row-t-maintenance"]')!.textContent).toContain('Maintenance')
        // Expiring documents: only the available truck's PUC is inside 30 days.
        expect(q('[data-testid="availability-row-t-available"]')!.textContent).toContain(`PUC ${plusDays(15)}`)
        expect(q('[data-testid="availability-row-t-busy"]')!.textContent).not.toContain('PUC')
        // Tiles: counts over the whole fleet, capacity of the available truck only.
        expect(q('[data-testid="availability-tile-available-now"]')!.textContent).toContain('1')
        expect(q('[data-testid="availability-tile-capacity-available"]')!.textContent).toContain('7,500 kg')
        expect(q('[data-testid="availability-tile-reserved"]')!.textContent).toContain('1')
        expect(q('[data-testid="availability-tile-on-job"]')!.textContent).toContain('1')
        expect(q('[data-testid="availability-tile-blocked"]')!.textContent).toContain('1')
        expect(text()).toContain('Last updated')
    })

    it('shows a loading status before the board arrives', async () => {
        h.getAssignableDrivers.mockReturnValue(new Promise(() => {}))
        h.list.mockReturnValue(new Promise(() => {}))
        await mountPage()
        expect(q('[data-testid="availability-loading"]')).not.toBeNull()
        expect(q('[role="status"]')?.getAttribute('aria-busy')).toBe('true')
    })

    it('filters the table by state without changing the summary tiles', async () => {
        await mountPage()
        await click(button(/^Available/))
        expect(q('[data-testid="availability-row-t-available"]')).not.toBeNull()
        expect(q('[data-testid="availability-row-t-busy"]')).toBeNull()
        expect(q('[data-testid="availability-row-t-reserved"]')).toBeNull()
        // Tiles still summarise the whole fleet.
        expect(q('[data-testid="availability-tile-available-now"]')!.textContent).toContain('1')
        expect(q('[data-testid="availability-tile-on-job"]')!.textContent).toContain('1')
        await click(button(/^On job/))
        expect(q('[data-testid="availability-row-t-busy"]')).not.toBeNull()
        expect(q('[data-testid="availability-row-t-available"]')).toBeNull()
        await click(button(/^All/))
        expect(q('[data-testid="availability-row-t-available"]')).not.toBeNull()
        expect(q('[data-testid="availability-row-t-busy"]')).not.toBeNull()
    })

    it('shows a retry banner on a load error and reloads on retry', async () => {
        h.getAssignableDrivers.mockRejectedValueOnce(new UserFacingError('Failed to load drivers'))
        await mountPage()
        const alert = q('[role="alert"]')
        expect(alert?.textContent).toContain('Could not load truck availability')
        expect(q('[data-testid="availability-denied"]')).toBeNull()
        await click(button(/try again/i))
        expect(h.getAssignableDrivers).toHaveBeenCalledTimes(2)
        expect(q('[role="alert"]')).toBeNull()
        expect(q('[data-testid="availability-row-t-available"]')).not.toBeNull()
    })

    it('shows the empty state when no truck has an assigned driver yet', async () => {
        h.getAssignableDrivers.mockResolvedValue([])
        h.list.mockResolvedValue([])
        await mountPage()
        expect(q('[data-testid="availability-empty"]')!.textContent).toContain('No trucks with an assigned driver yet')
        expect(q('table')).toBeNull()
    })

})

describe('AgencyAvailabilityPage auto-refresh', () => {
    it('refreshes both reads every 60 seconds', async () => {
        vi.useFakeTimers()
        try {
            await mountPageWithFakeTimers()
            expect(h.getAssignableDrivers).toHaveBeenCalledTimes(1)
            expect(h.list).toHaveBeenCalledTimes(1)
            await act(async () => {
                await vi.advanceTimersByTimeAsync(60_000)
            })
            expect(h.getAssignableDrivers).toHaveBeenCalledTimes(2)
            expect(h.list).toHaveBeenCalledTimes(2)
            await act(async () => {
                await vi.advanceTimersByTimeAsync(60_000)
            })
            expect(h.getAssignableDrivers).toHaveBeenCalledTimes(3)
        } finally {
            vi.useRealTimers()
        }
    })

    it('clears the interval on unmount', async () => {
        vi.useFakeTimers()
        try {
            await mountPageWithFakeTimers()
            expect(h.getAssignableDrivers).toHaveBeenCalledTimes(1)
            await act(async () => {
                root!.unmount()
            })
            root = null
            await act(async () => {
                await vi.advanceTimersByTimeAsync(180_000)
            })
            expect(h.getAssignableDrivers).toHaveBeenCalledTimes(1)
            expect(h.list).toHaveBeenCalledTimes(1)
        } finally {
            vi.useRealTimers()
        }
    })

    it('skips the refresh while the tab is hidden', async () => {
        vi.useFakeTimers()
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
        try {
            await mountPageWithFakeTimers()
            expect(h.getAssignableDrivers).toHaveBeenCalledTimes(1)
            await act(async () => {
                await vi.advanceTimersByTimeAsync(120_000)
            })
            expect(h.getAssignableDrivers).toHaveBeenCalledTimes(1)
        } finally {
            delete (document as { visibilityState?: string }).visibilityState
            vi.useRealTimers()
        }
    })

    it('refreshes on the manual Refresh button', async () => {
        await mountPage()
        await click(button(/^Refresh/))
        expect(h.getAssignableDrivers).toHaveBeenCalledTimes(2)
        expect(h.list).toHaveBeenCalledTimes(2)
        expect(q('[data-testid="availability-row-t-available"]')).not.toBeNull()
    })

    it('moves the Last updated stamp forward on a manual Refresh', async () => {
        vi.useFakeTimers()
        vi.setSystemTime(new Date(2026, 11, 1, 10, 0, 10))
        try {
            await mountPageWithFakeTimers()
            const stamp = () => q('[data-testid="availability-last-updated"]')?.textContent ?? ''
            expect(stamp()).toMatch(/10:00/)
            // 50 s after mount: the 60 s tick has not fired, so only the manual Refresh can move the stamp.
            await act(async () => {
                await vi.advanceTimersByTimeAsync(50_000)
            })
            await act(async () => {
                button(/^Refresh/)!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
                await vi.advanceTimersByTimeAsync(10)
            })
            expect(h.getAssignableDrivers).toHaveBeenCalledTimes(2)
            expect(stamp()).toMatch(/10:01/)
            expect(stamp()).not.toMatch(/10:00/)
        } finally {
            vi.useRealTimers()
        }
    })
})

describe('AgencyAvailabilityPage accessibility', () => {
    it('puts the table in a focusable overflow region named by its heading', async () => {
        await mountPage()
        const table = q('table') as HTMLTableElement
        expect(table).toBeTruthy()
        const region = table.parentElement as HTMLElement
        expect(region.getAttribute('role')).toBe('region')
        expect(region.tabIndex).toBe(0)
        expect(region.classList.contains('overflow-x-auto')).toBe(true)
        expect(region.classList.contains('relative')).toBe(true)
        expect(region.getAttribute('aria-label')).toBe('By truck table')
        expect(table.classList.contains('whitespace-nowrap')).toBe(true)
    })
})

// Launch a11y audit item 6: the by-truck scroll region has its own accessible name.
describe('AgencyAvailabilityPage landmarks (a11y audit item 6)', () => {
    it('names the by-truck scroll region uniquely and makes it keyboard reachable', async () => {
        await mountPage()
        const region = q('[aria-label="By truck table"]') as HTMLElement | null
        expect(region).not.toBeNull()
        expect(region!.getAttribute('role')).toBe('region')
        expect(region!.getAttribute('tabindex')).toBe('0')
        expect(q('[role="region"][aria-labelledby="availability-table-heading"]')).toBeNull()
    })
})

describe('AgencyAvailabilityPage service due (#137)', () => {
    it('shows service overdue or due soon next to the documents, and a dash otherwise', async () => {
        h.listVehicles.mockResolvedValue([
            { id: 't-available', service_interval_km: 20000, last_service_km: 0 },
            { id: 't-busy', service_interval_km: 20000, last_service_km: 0 },
            { id: 't-reserved', service_interval_km: 20000, last_service_km: 0 },
        ])
        h.listFuelLogs.mockResolvedValue([
            { truck_id: 't-available', odometer_km: 21000 },
            { truck_id: 't-busy', odometer_km: 19500 },
            { truck_id: 't-reserved', odometer_km: 5000 },
        ])
        await mountPage()
        await act(async () => {
            await new Promise((r) => setTimeout(r, 0))
        })
        expect(q('[data-testid="availability-service-t-available"]')!.textContent).toBe('Service overdue: 1,000 km past the km limit')
        expect(q('[data-testid="availability-service-t-busy"]')!.textContent).toBe('Service due soon: in 500 km')
        expect(q('[data-testid="availability-service-t-reserved"]')!.textContent).toBe('—')
        expect(q('[data-testid="availability-service-t-maintenance"]')!.textContent).toBe('—')
    })

    it('keeps the board working when the fleet read fails', async () => {
        h.listVehicles.mockRejectedValue(new Error('offline'))
        await mountPage()
        expect(q('[data-testid="availability-row-t-available"]')).not.toBeNull()
        expect(q('[data-testid="availability-service-t-available"]')!.textContent).toBe('—')
    })
})
