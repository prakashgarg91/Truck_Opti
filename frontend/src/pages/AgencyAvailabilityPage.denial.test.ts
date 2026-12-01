import { act } from 'react'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Truck availability read failures, end to end through the real agencyJobsApi wrapper. Only the
// Supabase transport is mocked: a refusal the database returns must reach the page as the denied
// panel, and a genuine failure must reach it as the connection banner.

const h = vi.hoisted(() => ({
    rpc: vi.fn(),
    invoke: vi.fn(),
    authState: { user: { id: 'agency-user-1' } },
}))

vi.mock('../lib/supabase', () => {
    const client: Record<string, unknown> = {}
    client.rpc = function (this: unknown, ...args: unknown[]) {
        // The real rpc() relies on `this`; a detached call must fail here as it would in the browser.
        if (this !== client) throw new TypeError('supabase.rpc called without its client as this')
        return h.rpc(...args)
    }
    client.functions = { invoke: h.invoke }
    return { supabase: client }
})
vi.mock('../utils/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('../stores/authStore', () => ({
    useAuthStore: () => h.authState,
}))

import AgencyAvailabilityPage from './AgencyAvailabilityPage'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

// One assignable truck in the shape agency_assignable_trucks returns.
const RPC_TRUCK = {
    truck_id: 't-available',
    vehicle_type: 'eicher_14ft',
    rc_number: 'RC-123',
    driver_id: 'driver-1',
    driver_full_name: 'Ravi Kumar',
    driver_phone: '9876543210',
    driver_rating: 4.9,
    payload_kg: 7500,
    is_available: true,
    maintenance_blocked: false,
    maintenance_blocked_until: null,
    insurance_expiry: '2099-01-01',
    fitness_expiry: null,
    permit_expiry: null,
    puc_expiry: null,
    reserved_windows: [],
}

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

beforeEach(() => {
    vi.clearAllMocks()
    h.rpc.mockResolvedValue({ data: [RPC_TRUCK], error: null })
    h.invoke.mockResolvedValue({ data: { jobs: [] }, error: null })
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

describe('AgencyAvailabilityPage through the real agencyJobsApi wrapper', () => {
    it('renders the board when the database returns trucks', async () => {
        await mountPage()
        expect(h.rpc).toHaveBeenCalledWith('agency_assignable_trucks')
        expect(q('[data-testid="availability-row-t-available"]')).not.toBeNull()
        expect(q('[data-testid="availability-denied"]')).toBeNull()
        expect(q('[role="alert"]')).toBeNull()
    })

    it.each([
        'Agency approval is required.',
        'Your access scope does not allow this action.',
        'Sign-in is required.',
    ])('shows the denied panel, not the connection banner, for the refusal "%s"', async (refusal) => {
        h.rpc.mockResolvedValue({ data: null, error: { message: refusal } })
        await mountPage()
        expect(q('[data-testid="availability-denied"]')).not.toBeNull()
        expect(q('[data-testid="availability-denied"]')!.textContent).toContain('You do not have access to truck availability')
        expect(q('[role="alert"]')).toBeNull()
        expect(q('table')).toBeNull()
    })

    it('shows the connection banner, not the denied panel, for a real failure', async () => {
        h.rpc.mockResolvedValue({ data: null, error: { message: 'upstream timeout while reading trucks' } })
        await mountPage()
        expect(q('[data-testid="availability-denied"]')).toBeNull()
        expect(q('[role="alert"]')?.textContent).toContain('Check your connection and try again.')
        // The raw server text never reaches the page.
        expect(document.body.textContent).not.toContain('upstream timeout')
    })
})
