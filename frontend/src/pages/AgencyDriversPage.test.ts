import { act } from 'react'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Agency Drivers: shared vehicle catalogue labels (never a raw code), a
// client-side search and status filter over the assigned roster, and no record
// id in the employment-card accessible names. The data layer is mocked.

const h = vi.hoisted(() => ({
    getSnapshot: vi.fn(),
    listEmployments: vi.fn(),
    listEmployedDrivers: vi.fn(),
    isAgencyDenial: vi.fn(() => false),
    hasScope: vi.fn<(scopes: readonly string[]) => boolean>(() => true),
    assignTruckToDriver: vi.fn(),
    revealEmploymentLicence: vi.fn(),
}))

vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }))

vi.mock('../services/agencyPortalApi', () => ({
    agencyDriversApi: {
        getSnapshot: h.getSnapshot,
        listEmployments: h.listEmployments,
        listEmployedDrivers: h.listEmployedDrivers,
        endEmployment: vi.fn(),
        revealEmploymentLicence: h.revealEmploymentLicence,
        assignTruckToDriver: h.assignTruckToDriver,
        unassignTruck: vi.fn(),
    },
    isAgencyDenial: h.isAgencyDenial,
}))

vi.mock('../hooks/useAgencyAccess', () => ({
    useAgencyAccess: () => ({ hasScope: (scopes: string[]) => h.hasScope(scopes), deniedTitle: 'Not allowed' }),
}))

vi.mock('../stores/authStore', () => ({
    useAuthStore: () => ({ user: { id: 'owner-1' } }),
}))

vi.mock('../components/DriverInvitationsPanel', () => ({ default: () => null }))

// The page loads WhatsApp consents on mount. Left unmocked, that call reaches the real client and
// its rejection lands after the test environment is torn down ("window is not defined").
vi.mock('../services/messagingConsentApi', async (importOriginal) => {
    const real = await importOriginal<typeof import('../services/messagingConsentApi')>()
    return { ...real, messagingConsentApi: { ...real.messagingConsentApi, listConsents: vi.fn(async () => []) } }
})

vi.mock('../utils/logger', () => ({ logger: { log: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import AgencyDriversPage from './AgencyDriversPage'

function driver(overrides: Record<string, unknown>) {
    return {
        id: 'drv-x',
        full_name: 'Driver',
        phone: '9000000000',
        vehicle_type: 'eicher_14ft',
        home_city: null,
        rating: null,
        total_trips: 0,
        status: 'active',
        is_online: false,
        active_job_id: null,
        truck_id: null,
        ...overrides,
    }
}

const DRIVERS = [
    driver({ id: 'd1', full_name: 'Ravi Kumar', phone: '9811111111', home_city: 'Mumbai', is_online: true }),
    driver({ id: 'd2', full_name: 'Sunita Devi', phone: '9822222222', home_city: 'Jaipur', is_online: false }),
    driver({ id: 'd3', full_name: 'Amit Shah', phone: '9833333333', home_city: 'Pune', is_online: true, active_job_id: 'job-9', truck_id: 't2' }),
]

const TRUCKS = [
    { id: 't1', vehicle_type: 'volvo_40ft', rc_number: 'KA05EK1111' },
    { id: 't2', vehicle_type: 'tata_ace', rc_number: 'TN01QQ0001' },
    { id: 't3', vehicle_type: 'mystery_code', rc_number: 'GJ01XX0002' },
]

/** Employed-drivers RPC row for a roster fixture (truck columns mirror the snapshot trucks). */
function employedRow(d: ReturnType<typeof driver>) {
    const truck = TRUCKS.find(t => t.id === d.truck_id)
    return {
        driver_id: d.id,
        full_name: d.full_name,
        phone: d.phone,
        home_city: d.home_city,
        vehicle_type: d.vehicle_type,
        rating: d.rating,
        total_trips: d.total_trips,
        truck_id: d.truck_id,
        truck_rc_number: truck?.rc_number ?? null,
        employed_since: '2026-01-01T00:00:00Z',
    }
}

let container: HTMLElement | null = null
let root: Root | null = null

async function mountPage(): Promise<void> {
    container = document.createElement('div')
    document.body.appendChild(container)
    await act(async () => {
        root = createRoot(container as HTMLElement)
        root.render(createElement(MemoryRouter, null, createElement(AgencyDriversPage)))
    })
}

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
        if (predicate()) return
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 10))
        })
    }
    throw new Error(`Timed out waiting for ${label}`)
}

function queryOne(selector: string): HTMLElement | null {
    return container?.querySelector(selector) as HTMLElement | null
}

function driverNames(): string[] {
    return Array.from(container?.querySelectorAll('p.font-semibold') ?? [])
        .map((p) => p.textContent || '')
        .filter((t) => t.length > 0)
}

function setInput(input: HTMLInputElement, value: string): void {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, value)
    act(() => {
        input.dispatchEvent(new Event('input', { bubbles: true }))
    })
}

function setSelect(select: HTMLSelectElement, value: string): void {
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
    setter?.call(select, value)
    act(() => {
        select.dispatchEvent(new Event('change', { bubbles: true }))
    })
}

describe('AgencyDriversPage roster labels, search and status filter', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        h.getSnapshot.mockResolvedValue({ trucks: TRUCKS, drivers: DRIVERS })
        h.listEmployments.mockResolvedValue([])
        h.listEmployedDrivers.mockResolvedValue(DRIVERS.map(employedRow))
        h.isAgencyDenial.mockReturnValue(false)
        h.hasScope.mockReturnValue(true)
    })

    afterEach(() => {
        act(() => { root?.unmount() })
        container?.remove()
        container = null
        root = null
    })

    it('unassigned trucks use the shared catalogue label and never show a raw code', async () => {
        await mountPage()
        await waitFor(() => queryOne('#drivers-search') !== null, 'roster')
        const text = container?.textContent || ''
        expect(text).toContain('Volvo 40ft Container (25T) · KA05EK1111')
        expect(text).toContain('Other truck type · GJ01XX0002')
        expect(text).not.toContain('volvo_40ft')
        expect(text).not.toContain('mystery_code')
    })

    it('search matches name, phone or city and reports when nothing matches', async () => {
        await mountPage()
        await waitFor(() => queryOne('#drivers-search') !== null, 'roster')
        const search = queryOne('#drivers-search') as HTMLInputElement

        setInput(search, 'jaipur')
        expect(driverNames()).toEqual(['Sunita Devi'])

        setInput(search, '9833')
        expect(driverNames()).toEqual(['Amit Shah'])

        setInput(search, 'RAVI')
        expect(driverNames()).toEqual(['Ravi Kumar'])

        setInput(search, 'nobody-here')
        expect(driverNames()).toEqual([])
        expect(queryOne('[data-testid="drivers-no-matches"]')).not.toBeNull()

        setInput(search, '')
        expect(driverNames()).toHaveLength(3)
        expect(queryOne('[data-testid="drivers-no-matches"]')).toBeNull()
    })

    it('the status filter shows online, offline or on-trip drivers only', async () => {
        await mountPage()
        await waitFor(() => queryOne('#drivers-status-filter') !== null, 'status filter')
        const status = queryOne('#drivers-status-filter') as HTMLSelectElement

        setSelect(status, 'online')
        expect(driverNames()).toEqual(['Ravi Kumar', 'Amit Shah'])

        setSelect(status, 'offline')
        expect(driverNames()).toEqual(['Sunita Devi'])

        setSelect(status, 'on_trip')
        expect(driverNames()).toEqual(['Amit Shah'])

        setSelect(status, 'all')
        expect(driverNames()).toHaveLength(3)
    })

    it('an employment card action is named by the licence number, never by a record id', async () => {
        h.listEmployments.mockResolvedValue([
            {
                id: 'emp-uuid-1234567890', driver_id: 'd1', status: 'active', version: 1, licence_masked: null,
                licence_expiry: null, licence_class: null, contact_phone: null,
            },
        ])
        await mountPage()
        await waitFor(() => queryOne('[data-testid="employment-card"]') !== null, 'employment card')
        const button = container?.querySelector('[data-testid="employment-card"] button') as HTMLButtonElement
        expect(button.getAttribute('aria-label')).toBe('End employment record')
        expect(container?.innerHTML || '').not.toContain('emp-uuid')
    })
})

describe('AgencyDriversPage licence masking: masked for staff, reveal for owner and finance only', () => {
    const EMPLOYMENT = {
        id: 'emp-1', driver_id: 'd1', agency_id: 'ag-1', status: 'active', version: 1,
        licence_masked: 'XXXXXXXXXXX1234', licence_class: 'LMV-TR', licence_expiry: '2030-01-01',
        contact_phone: null, created_at: null, updated_at: null,
    }

    beforeEach(() => {
        vi.clearAllMocks()
        h.getSnapshot.mockResolvedValue({ trucks: TRUCKS, drivers: DRIVERS })
        h.listEmployedDrivers.mockResolvedValue(DRIVERS.map(employedRow))
        h.listEmployments.mockResolvedValue([EMPLOYMENT])
        h.isAgencyDenial.mockReturnValue(false)
        h.assignTruckToDriver.mockResolvedValue(undefined)
        h.revealEmploymentLicence.mockResolvedValue('DL-0420191234')
    })

    afterEach(() => {
        act(() => { root?.unmount() })
        container?.remove()
        container = null
        root = null
    })

    it('a fleet manager sees only the masked licence and no Reveal control', async () => {
        h.hasScope.mockImplementation((scopes: readonly string[]) => scopes.includes('fleet_manager'))
        await mountPage()
        await waitFor(() => queryOne('[data-testid="employment-card"]') !== null, 'employment card')
        const card = queryOne('[data-testid="employment-card"]') as HTMLElement
        expect(card.textContent).toContain('XXXXXXXXXXX1234')
        expect(card.textContent).not.toContain('Reveal')
        expect(card.querySelector('button[aria-label^="Reveal"]')).toBeNull()
        expect((card.querySelector('button') as HTMLButtonElement).getAttribute('aria-label'))
            .toBe('End employment record XXXXXXXXXXX1234')
    })

    it('finance sees a Reveal control, reveals with a reason through the agency API, and never before', async () => {
        h.hasScope.mockImplementation((scopes: readonly string[]) => scopes.includes('finance'))
        await mountPage()
        await waitFor(() => queryOne('[data-testid="employment-card"]') !== null, 'employment card')
        const card = queryOne('[data-testid="employment-card"]') as HTMLElement
        expect(h.revealEmploymentLicence).not.toHaveBeenCalled()

        const reveal = Array.from(card.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Reveal') as HTMLButtonElement
        expect(reveal).toBeTruthy()
        await act(async () => { reveal.click() })

        const input = card.querySelector('input') as HTMLInputElement
        setInput(input, 'Payroll licence check')
        await act(async () => {
            card.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
        })

        expect(h.revealEmploymentLicence).toHaveBeenCalledWith('emp-1', 'Payroll licence check')
        await waitFor(() => (queryOne('[data-testid="employment-card"]')?.textContent ?? '').includes('DL-0420191234'), 'revealed value')
    })

    it('the masked licence is never shown as the full value on the page before a reveal', async () => {
        h.hasScope.mockImplementation((scopes: readonly string[]) => scopes.includes('finance'))
        await mountPage()
        await waitFor(() => queryOne('[data-testid="employment-card"]') !== null, 'employment card')
        expect(container?.innerHTML || '').not.toContain('DL-0420191234')
    })
})

describe('AgencyDriversPage employed roster: no-truck state, assign action, role and load states', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        h.getSnapshot.mockResolvedValue({ trucks: TRUCKS, drivers: DRIVERS })
        h.listEmployments.mockResolvedValue([])
        h.listEmployedDrivers.mockResolvedValue(DRIVERS.map(employedRow))
        h.isAgencyDenial.mockReturnValue(false)
        h.hasScope.mockReturnValue(true)
        h.assignTruckToDriver.mockResolvedValue(undefined)
    })

    afterEach(() => {
        act(() => { root?.unmount() })
        container?.remove()
        container = null
        root = null
    })

    it('an employed driver with no truck is listed with a No truck yet state and an Assign truck action', async () => {
        h.listEmployedDrivers.mockResolvedValue([
            employedRow(driver({ id: 'dn', full_name: 'Nina No-Truck', phone: '9844444444', home_city: 'Nagpur' })),
            ...DRIVERS.map(employedRow),
        ])
        h.getSnapshot.mockResolvedValue({ trucks: TRUCKS, drivers: [] })
        await mountPage()
        await waitFor(() => queryOne('[data-testid="driver-no-truck"]') !== null, 'no-truck badge')
        expect(driverNames()).toContain('Nina No-Truck')
        const action = container?.querySelector('button[aria-label="Assign truck to Nina No-Truck"]') as HTMLButtonElement | null
        expect(action).not.toBeNull()
        expect(action?.textContent?.trim()).toBe('Assign truck')
        expect(action?.disabled).toBe(false)
    })

    it('a driver who already has a truck shows the truck and no No truck yet badge', async () => {
        await mountPage()
        await waitFor(() => queryOne('[data-testid="driver-truck"]') !== null, 'truck line')
        expect(queryOne('[data-testid="driver-truck"]')?.textContent).toContain('TN01QQ0001')
        // Ravi and Sunita have no truck, Amit has one.
        expect(container?.querySelectorAll('[data-testid="driver-no-truck"]').length).toBe(2)
    })

    it('Assign truck opens a dialog that offers only unassigned trucks, and Escape closes it', async () => {
        await mountPage()
        await waitFor(() => queryOne('button[aria-label="Assign truck to Ravi Kumar"]') !== null, 'assign action')
        const action = queryOne('button[aria-label="Assign truck to Ravi Kumar"]') as HTMLButtonElement
        await act(async () => { action.click() })
        const dialog = queryOne('[role="dialog"][aria-labelledby="assign-truck-title"]')
        expect(dialog).not.toBeNull()
        const options = Array.from(container?.querySelectorAll('#assign-truck-select option') ?? []).map(o => o.textContent || '')
        // t2 is already on Amit Shah's truck, so only t1 and t3 are offered.
        expect(options.some(o => o.includes('KA05EK1111'))).toBe(true)
        expect(options.some(o => o.includes('GJ01XX0002'))).toBe(true)
        expect(options.some(o => o.includes('TN01QQ0001'))).toBe(false)
        await act(async () => {
            dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        })
        expect(queryOne('[role="dialog"][aria-labelledby="assign-truck-title"]')).toBeNull()
    })

    it('assigning a truck calls the existing assign-truck command with the chosen truck and driver', async () => {
        await mountPage()
        await waitFor(() => queryOne('button[aria-label="Assign truck to Ravi Kumar"]') !== null, 'assign action')
        await act(async () => { (queryOne('button[aria-label="Assign truck to Ravi Kumar"]') as HTMLButtonElement).click() })
        const select = queryOne('#assign-truck-select') as HTMLSelectElement
        setSelect(select, 't1')
        const submit = Array.from(container?.querySelectorAll('[role="dialog"] button') ?? [])
            .find(b => b.textContent?.trim() === 'Assign') as HTMLButtonElement
        await act(async () => { submit.click() })
        expect(h.assignTruckToDriver).toHaveBeenCalledWith('t1', 'd1')
    })

    it('a viewer (no fleet scope) sees the Assign truck action disabled', async () => {
        h.hasScope.mockReturnValue(false)
        h.listEmployedDrivers.mockResolvedValue([employedRow(driver({ id: 'dn', full_name: 'Nina No-Truck' }))])
        await mountPage()
        await waitFor(() => queryOne('button[aria-label="Assign truck to Nina No-Truck"]') !== null, 'assign action')
        const action = queryOne('button[aria-label="Assign truck to Nina No-Truck"]') as HTMLButtonElement
        expect(action.disabled).toBe(true)
    })

    it('an empty employed roster shows the empty state', async () => {
        h.listEmployedDrivers.mockResolvedValue([])
        h.getSnapshot.mockResolvedValue({ trucks: [], drivers: [] })
        await mountPage()
        await waitFor(() => queryOne('[data-testid="drivers-empty"]') !== null, 'empty state')
        expect(container?.textContent).toContain('No employed drivers yet')
    })

    it('a controlled agency denial on the roster renders the denied state, not the error state', async () => {
        h.listEmployedDrivers.mockRejectedValue(new Error('Your access scope does not allow this action.'))
        h.isAgencyDenial.mockReturnValue(true)
        await mountPage()
        await waitFor(() => queryOne('[data-testid="drivers-denied"]') !== null, 'denied state')
        expect(queryOne('[data-testid="drivers-error"]')).toBeNull()
    })

    it('a roster load failure renders the retryable error state', async () => {
        h.listEmployedDrivers.mockRejectedValue(new Error('network down'))
        await mountPage()
        await waitFor(() => queryOne('[data-testid="drivers-error"]') !== null, 'error state')
        expect(queryOne('[data-testid="drivers-denied"]')).toBeNull()
    })
})
