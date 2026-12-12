import { act } from 'react'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// ============================================================================
// Regression suite for AgencyJobsPage (agency job board: list, filters,
// customer authorizations, offers and status actions).
//
// Pins the CURRENT behaviour of the page against its two service clients:
//   - agencyJobsApi from ../services/agencyPortalApi (Edge-function client):
//     list / updateStatus / assignDriver / getAssignableDrivers /
//     getDriverLatestLocation (agency_trip_live since OPS-4)
//   - agencyJobsApi from ../services/agencySupabaseApi (direct RLS client,
//     TO-143-D1 consent-gated job creation): listAuthorizations / createJob
//
// FINDING (recorded, not fixed, not asserted as correct): if the page ever
// mounts while the auth user is not hydrated (user?.id == null), fetchAgency()
// returns before setLoading(false), so the page stays on the loading spinner
// forever instead of showing a signed-out/empty state. Unreachable through
// App.tsx today because the agency routes sit behind ProtectedRoute; the
// loading test below uses a never-resolving list() instead of pinning this.
//
// OPS-4: opening "Track Live" fetches the driver location once (the polling
// effect's immediate call); the earlier double fetch was removed.
// ============================================================================

const h = vi.hoisted(() => ({
    // Edge-function client (../services/agencyPortalApi)
    list: vi.fn(),
    listPlanJobIds: vi.fn(),
    updateStatus: vi.fn(),
    assignDriver: vi.fn(),
    holdTruck: vi.fn(),
    getAssignableDrivers: vi.fn(),
    getDriverLatestLocation: vi.fn(),
    getOfferStates: vi.fn(),
    // Direct RLS client (../services/agencySupabaseApi)
    listAuthorizations: vi.fn(),
    createJob: vi.fn(),
    listJobTruckTypes: vi.fn(),
    // Driver directory (../services/agencyPayrollApi)
    listDriverDirectory: vi.fn(),
    // Trip OTPs (../services/agencyTripCodesApi, OPS-2)
    getTripCodes: vi.fn(),
    // react-hot-toast
    toastPlain: vi.fn(),
    toastError: vi.fn(),
    toastSuccess: vi.fn(),
    authState: { user: { id: 'agency-user-1' } },
}))

vi.mock('react-hot-toast', () => ({
    default: Object.assign(h.toastPlain, { error: h.toastError, success: h.toastSuccess }),
}))

vi.mock('../services/agencyPortalApi', () => ({
    agencyJobsApi: {
        list: h.list,
        updateStatus: h.updateStatus,
        assignDriver: h.assignDriver,
        holdTruck: h.holdTruck,
        getAssignableDrivers: h.getAssignableDrivers,
        getDriverLatestLocation: h.getDriverLatestLocation,
        getOfferStates: h.getOfferStates,
    },
}))

vi.mock('../services/agencySupabaseApi', () => ({
    agencyJobsApi: {
        listAuthorizations: h.listAuthorizations,
        createJob: h.createJob,
        listJobTruckTypes: h.listJobTruckTypes,
    },
}))

vi.mock('../services/agencyPayrollApi', () => ({
    agencyPayrollApi: {
        listDriverDirectory: h.listDriverDirectory,
    },
}))

vi.mock('../services/agencyLoadPlansApi', () => ({
    agencyLoadPlansApi: { listPlanJobIds: h.listPlanJobIds },
}))

vi.mock('../services/agencyTripCodesApi', () => ({
    getTripCodes: h.getTripCodes,
}))

vi.mock('../stores/authStore', () => ({
    useAuthStore: () => h.authState,
}))

// The real wrapper lazy-loads Leaflet/Google map views; replace it so the
// suite never touches a map stack and can assert what the page passes in.
vi.mock('../components/MapViewWrapper', () => ({
    default: (props: { markers?: Array<{ id: string; label?: string }>; center?: number[] }) =>
        createElement(
            'div',
            {
                'data-testid': 'map-view',
                'data-center': (props.center ?? []).join(','),
            },
            (props.markers ?? []).map((m) => `${m.id}:${m.label ?? ''}`).join('|'),
        ),
}))

import AgencyJobsPage from './AgencyJobsPage'
import { withGate, gateFor, sbError, SB003_ERROR } from '../components/billing/testGate'
import type { BillingGate } from '../components/billing/BillingGate'
import { JOB_ALREADY_ASSIGNED_MESSAGE } from '../services/agencyJobAssignCopy'
import { UserFacingError } from '../utils/userFacingError'

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

// Pinned clock: only Date is faked, so the helpers' setTimeout(0) flush stays
// real and no test ever waits out the page's real 15s polling interval.
const NOW = new Date('2026-11-06T09:15:00Z')
const JOB_AT = '2026-11-05T12:00:00Z'
const AUTH_AT = '2026-11-01T00:00:00Z'
const LOC_AT = '2026-11-06T06:30:00Z'
const AUTH_SHIPMENT_ID = '11111111-2222-3333-4444-555555555555'
const JOB_SHIPMENT_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'

type Row = Record<string, unknown>

// Raw job_offers join the agency-portal-jobs edge function returns from GET.
const row = (over: Row = {}): Row => ({
    id: 'job-1',
    shipment_id: JOB_SHIPMENT_ID,
    status: 'pending',
    fare: 1500,
    driver_id: null,
    created_at: JOB_AT,
    updated_at: JOB_AT,
    shipments: {
        shipment_id: 'SHIP-REF-1',
        origin: 'Mumbai',
        destination: 'Pune',
        total_weight: 1200,
        estimated_cost: 999,
    },
    ...over,
})

const TRUCK_RAVI: Row = {
    id: 'truck-1',
    vehicle_type: 'eicher_14ft',
    rc_number: 'RC-123',
    driver_id: 'driver-1',
    drivers: { id: 'driver-1', full_name: 'Ravi Kumar', phone: '9876543210', rating: 4.9 },
}
const TRUCK_MEENA: Row = {
    id: 'truck-2',
    vehicle_type: 'tata_407',
    rc_number: 'RC-456',
    driver_id: 'driver-2',
    drivers: { id: 'driver-2', full_name: 'Meena Singh', phone: '9812345678', rating: 0 },
}
const TRUCK_UNSTAFFED: Row = {
    id: 'truck-3',
    vehicle_type: 'tata_ace',
    rc_number: 'RC-789',
    driver_id: null,
    drivers: null,
}

const AUTHORIZATION = {
    shipment_id: AUTH_SHIPMENT_ID,
    created_at: AUTH_AT,
    reference: null,
    origin: null,
    destination: null,
    total_weight: null,
    vehicle_type: null,
    pickup_date: null,
    status: null,
}

// The page renders dates through fixed en-IN formats; mirror the exact
// options so assertions stay timezone-independent but still pin the format.
const fmtJobStamp = (iso: string) =>
    new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
const fmtAuthStamp = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })
const fmtLocClock = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })
const inr = (n: number) => n.toLocaleString('en-IN')

let root: Root | null = null
let container: HTMLElement | null = null

async function mountPage(gate?: BillingGate): Promise<HTMLElement> {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(gate ? withGate(createElement(AgencyJobsPage), gate) : createElement(AgencyJobsPage))
        await new Promise((r) => setTimeout(r, 0))
    })
    return container
}

beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    h.list.mockResolvedValue([])
    h.listPlanJobIds.mockResolvedValue(new Set())
    h.listAuthorizations.mockResolvedValue([])
    h.updateStatus.mockResolvedValue(undefined)
    h.assignDriver.mockResolvedValue(undefined)
    h.holdTruck.mockResolvedValue(undefined)
    h.getAssignableDrivers.mockResolvedValue([])
    h.getDriverLatestLocation.mockResolvedValue(null)
    h.getOfferStates.mockResolvedValue({})
    h.createJob.mockResolvedValue({ job: null, alreadyExists: false })
    h.listJobTruckTypes.mockResolvedValue({})
    h.listDriverDirectory.mockResolvedValue([])
})

afterEach(async () => {
    if (root) {
        await act(async () => root!.unmount())
        root = null
    }
    container?.remove()
    container = null
    document.title = ''
    vi.useRealTimers()
})

const q = (sel: string) => (container as HTMLElement).querySelector(sel)
const text = () => (container as HTMLElement).textContent || ''
const buttons = (re: RegExp) =>
    Array.from((container as HTMLElement).querySelectorAll('button')).filter((b) => re.test(b.textContent || ''))

async function click(button: Element) {
    await act(async () => {
        button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        await new Promise((r) => setTimeout(r, 0))
    })
}

async function type(input: HTMLInputElement, value: string) {
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
        input.dispatchEvent(new Event('input', { bubbles: true }))
    })
}

const fareInput = () => q(`input[aria-label="Fare for shipment ${AUTH_SHIPMENT_ID}"]`) as HTMLInputElement

describe('AgencyJobsPage', () => {
    it('renders only the centered spinner while the first job list is pending', async () => {
        h.list.mockReturnValue(new Promise(() => {}))
        h.listAuthorizations.mockReturnValue(new Promise(() => {}))
        await mountPage()
        expect(q('h1')).toBeNull()
        expect((container as HTMLElement).querySelectorAll('button')).toHaveLength(0)
        expect(q('svg.animate-spin')).not.toBeNull()
        expect(h.list).toHaveBeenCalledTimes(1)
    })

    it('empty state: zero jobs shown, empty-board copy and empty-authorizations copy', async () => {
        await mountPage()
        expect(text()).toContain('Jobs')
        expect(text()).toContain('0 jobs shown')
        expect(text()).toContain('No jobs found')
        expect(text()).toContain('Jobs will appear here once you start receiving bookings.')
        expect(text()).toContain('No customer authorizations yet')
        expect(text()).toContain('enters your agency code') // BOOK-11: no raw agency ID
        // anchored so the Accepted/... status filter tabs do not match
        expect(buttons(/^(Accept|Decline|Assign Driver|Track Live|Confirm Delivery)$/)).toHaveLength(0)
    })

    it('list failure shows one calm error state with a 44px Retry, no toast, no job count (#131)', async () => {
        h.list.mockRejectedValueOnce(new Error('edge function down'))
        await mountPage()
        expect(h.toastError).not.toHaveBeenCalled()
        expect(q('[data-testid="jobs-count"]')?.textContent?.trim()).toBe('Jobs could not be loaded')
        expect(text()).not.toMatch(/\d+ jobs? shown/)
        expect(buttons(/\(\d+\)/)).toHaveLength(0)
        expect(q('h1')).not.toBeNull()
        expect(q('[data-testid="jobs-error"]')).not.toBeNull()
        expect(text()).toContain("We couldn't load your jobs.")
        expect(text()).not.toContain('No jobs found')
        const retry = buttons(/Retry/)
        expect(retry).toHaveLength(1)
        expect(retry[0].className).toContain('min-h-[44px]')
        expect(retry[0].className).toContain('focus-visible:ring-2')
    })

    it('Retry refetches once and a successful answer replaces the error state with the jobs', async () => {
        h.list.mockRejectedValueOnce(new Error('edge function down'))
        await mountPage()
        h.list.mockResolvedValueOnce([row()])
        await act(async () => {
            buttons(/Retry/)[0].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
            await new Promise((r) => setTimeout(r, 0))
        })
        expect(h.list).toHaveBeenCalledTimes(2)
        expect(q('[data-testid="jobs-error"]')).toBeNull()
        expect(text()).toContain('1 job shown')
    })

    it('authorizations failure renders the role=alert retry copy while jobs still load', async () => {
        h.listAuthorizations.mockRejectedValueOnce(new Error('rls denied'))
        h.list.mockResolvedValue([row()])
        await mountPage()
        const alert = q('[role="alert"]')
        expect(alert?.textContent).toContain('Failed to load authorizations. Refresh the page to retry.')
        expect(text()).not.toContain('No customer authorizations yet')
        expect(text()).toContain('Mumbai')
        expect(h.toastError).not.toHaveBeenCalled()
    })

    it('happy path: maps edge rows into cards for every status, with counts and the page title', async () => {
        h.list.mockResolvedValue([
            row({ id: 'job-p', status: 'pending' }),
            row({ id: 'job-a', status: 'accepted' }),
            row({ id: 'job-t', status: 'in_transit', driver_id: 'driver-1' }),
            row({ id: 'job-d', status: 'delivered' }),
            row({ id: 'job-c', status: 'cancelled' }),
        ])
        await mountPage()
        expect(document.title).toBe('Agency Jobs - TruckOpti')
        expect(text()).toContain('5 jobs shown')
        expect(text()).toContain('SHIP-REF-1')
        expect(text()).toContain('Mumbai')
        expect(text()).toContain('Pune')
        expect(text()).toContain('1200 kg')
        expect(text()).toContain('₹' + inr(1500))
        expect(text()).toContain(fmtJobStamp(JOB_AT))
        for (const label of ['Pending', 'Accepted', 'In Transit', 'Delivered', 'Cancelled']) {
            expect(text()).toContain(label)
        }
        // filter tabs carry per-status counts of the unfiltered list (no
        // space between label and count in the rendered text)
        const pendingTab = buttons(/^Pending/)[0]
        expect(pendingTab?.textContent).toBe('Pending(1)')
        expect(buttons(/^Accept$/)).toHaveLength(1)
        expect(buttons(/^Decline$/)).toHaveLength(1)
        expect(buttons(/Assign Driver/)).toHaveLength(1)
        expect(buttons(/Track Live/)).toHaveLength(1)
        expect(buttons(/Confirm Delivery/)).toHaveLength(1)
    })

    it('mapping fallbacks: a row without shipment join shows em-dash route, 0 kg and no fare', async () => {
        h.list.mockResolvedValue([row({ shipments: null, fare: null })])
        await mountPage()
        expect(text()).toContain('Shipment')
        expect(text()).not.toContain('SHIP-REF-1')
        expect(text()).not.toContain(JOB_SHIPMENT_ID.slice(-8))
        expect(text()).toContain('—')
        expect(text()).toContain('0 kg')
        expect(text()).not.toContain('₹')
    })

    it('no job fare and no shipment freight yet shows Price on confirmation (BOOK-2)', async () => {
        h.list.mockResolvedValue([row({ fare: null, shipments: { shipment_id: 'SHIP-REF-1', origin: 'Mumbai', destination: 'Pune', total_weight: 100, estimated_cost: null } })])
        await mountPage()
        expect(text()).toContain('Price on confirmation')
        expect(text()).not.toContain('₹')
    })

    it('fare falls back to the shipment estimated cost when the job fare is null', async () => {
        h.list.mockResolvedValue([row({ fare: null })])
        await mountPage()
        expect(text()).toContain('₹' + inr(999))
    })

    it('a shipments array join is unwrapped to its first element', async () => {
        h.list.mockResolvedValue([
            row({
                shipments: [{ shipment_id: 'SHIP-ARR', origin: 'Delhi', destination: 'Agra', total_weight: 500, estimated_cost: 50 }],
            }),
        ])
        await mountPage()
        expect(text()).toContain('Delhi')
        expect(text()).toContain('Agra')
        expect(text()).toContain('500 kg')
        expect(text()).not.toContain('Mumbai')
    })

    it('filter tabs narrow the board by status and All restores it', async () => {
        const transitShipments = { shipment_id: 'SHIP-TRANSIT', origin: 'Delhi', destination: 'Jaipur', total_weight: 800, estimated_cost: 800 }
        h.list.mockResolvedValue([
            row({ id: 'job-p', status: 'pending' }),
            row({ id: 'job-t1', status: 'in_transit', driver_id: 'driver-1', shipments: transitShipments }),
            row({ id: 'job-t2', status: 'in_transit', driver_id: 'driver-2', shipments: transitShipments }),
        ])
        await mountPage()
        const transitTab = buttons(/^In Transit/)[0]
        expect(transitTab?.textContent).toBe('In Transit(2)')
        await click(transitTab as HTMLButtonElement)
        expect(text()).toContain('2 jobs shown')
        expect(text()).toContain('Jaipur')
        expect(text()).not.toContain('Mumbai')
        await click(buttons(/^All$/)[0])
        expect(text()).toContain('3 jobs shown')
        expect(text()).toContain('Mumbai')
    })

    it('Accept sends updateStatus(job, accepted), flips the card optimistically and drops the pending actions', async () => {
        h.list.mockResolvedValue([row({ id: 'job-p', status: 'pending' })])
        await mountPage()
        await click(buttons(/^Accept$/)[0])
        expect(h.updateStatus).toHaveBeenCalledTimes(1)
        expect(h.updateStatus).toHaveBeenCalledWith('job-p', 'accepted')
        expect(h.toastSuccess).toHaveBeenCalledWith('Job accepted!')
        expect(buttons(/^Accept$/)).toHaveLength(0)
        expect(buttons(/^Decline$/)).toHaveLength(0)
        expect(buttons(/Assign Driver/)).toHaveLength(1)
    })

    it('a pending job from the agency\'s own load plan reads Ready to dispatch, not Accept', async () => {
        h.list.mockResolvedValue([row({ id: 'job-plan', status: 'pending' }), row({ id: 'job-in', status: 'pending' })])
        h.listPlanJobIds.mockResolvedValue(new Set(['job-plan']))
        await mountPage()
        expect(h.listPlanJobIds).toHaveBeenCalledWith(['job-plan', 'job-in'])
        expect(buttons(/^Accept$/)).toHaveLength(1)
        expect(buttons(/^Decline$/)).toHaveLength(1)
        expect(buttons(/^Ready to dispatch$/)).toHaveLength(1)
        expect(buttons(/^Cancel load$/)).toHaveLength(1)
        expect(text()).toContain('Your own load from an approved load plan')
        await click(buttons(/^Ready to dispatch$/)[0])
        expect(h.updateStatus).toHaveBeenCalledWith('job-plan', 'accepted')
        expect(h.toastSuccess).toHaveBeenCalledWith('Load ready to dispatch')
    })

    it('keeps Accept and Decline when the plan lookup fails', async () => {
        h.list.mockResolvedValue([row({ id: 'job-p', status: 'pending' })])
        h.listPlanJobIds.mockRejectedValue(new Error('down'))
        await mountPage()
        expect(buttons(/^Accept$/)).toHaveLength(1)
        expect(buttons(/^Ready to dispatch$/)).toHaveLength(0)
    })

    it('Decline sends updateStatus(job, cancelled) and re-labels the card', async () => {
        h.list.mockResolvedValue([row({ id: 'job-p', status: 'pending' })])
        await mountPage()
        await click(buttons(/^Decline$/)[0])
        expect(h.updateStatus).toHaveBeenCalledWith('job-p', 'cancelled')
        expect(h.toastSuccess).toHaveBeenCalledWith('Job declined')
        expect(buttons(/^Accept$/)).toHaveLength(0)
        expect(buttons(/^Decline$/)).toHaveLength(0)
    })

    it('a failed Accept toasts once and leaves the job pending with working actions', async () => {
        h.updateStatus.mockRejectedValueOnce(new Error('edge down'))
        h.list.mockResolvedValue([row({ id: 'job-p', status: 'pending' })])
        await mountPage()
        await click(buttons(/^Accept$/)[0])
        expect(h.toastError).toHaveBeenCalledTimes(1)
        expect(h.toastError).toHaveBeenCalledWith('Failed to accept job')
        expect(text()).toContain('Pending')
        expect(buttons(/^Accept$/)).toHaveLength(1)
        const accept = buttons(/^Accept$/)[0] as HTMLButtonElement
        expect(accept.disabled).toBe(false)
    })

    it('a refused Accept shows the server reason, not a generic failure (OPS-12)', async () => {
        h.updateStatus.mockRejectedValueOnce(new UserFacingError('This job cannot move to that status from its current one.'))
        h.list.mockResolvedValue([row({ id: 'job-p', status: 'pending' })])
        await mountPage()
        await click(buttons(/^Accept$/)[0])
        expect(h.toastError).toHaveBeenCalledWith('This job cannot move to that status from its current one.')
        expect(h.toastError).not.toHaveBeenCalledWith('Failed to accept job')
    })

    it('SB003 on Accept shows the dispatch-locked prompt instead of a toast (OPS-12)', async () => {
        h.updateStatus.mockRejectedValueOnce(sbError(SB003_ERROR))
        h.list.mockResolvedValue([row({ id: 'job-p', status: 'pending' })])
        await mountPage()
        await click(buttons(/^Accept$/)[0])
        expect(text()).toContain('Dispatch is locked')
        expect(h.toastError).not.toHaveBeenCalled()
    })

    it('a refused Confirm Delivery shows the server reason (OPS-12)', async () => {
        h.updateStatus.mockRejectedValueOnce(new UserFacingError('This job cannot move to that status from its current one.'))
        h.list.mockResolvedValue([row({ id: 'job-t', status: 'in_transit', driver_id: 'driver-1' })])
        await mountPage()
        await click(buttons(/Confirm Delivery/)[0])
        expect(h.toastError).toHaveBeenCalledWith('This job cannot move to that status from its current one.')
        expect(buttons(/Confirm Delivery/)).toHaveLength(1)
    })

    it('SB003 on Confirm Delivery shows the dispatch-locked prompt instead of a toast (OPS-12)', async () => {
        h.updateStatus.mockRejectedValueOnce(sbError(SB003_ERROR))
        h.list.mockResolvedValue([row({ id: 'job-t', status: 'in_transit', driver_id: 'driver-1' })])
        await mountPage()
        await click(buttons(/Confirm Delivery/)[0])
        expect(text()).toContain('Dispatch is locked')
        expect(h.toastError).not.toHaveBeenCalled()
    })

    it('job cards show the truck type label and the assigned driver name from the directory', async () => {
        h.list.mockResolvedValue([
            row({ id: 'job-t', status: 'accepted', driver_id: 'driver-1' }),
            row({ id: 'job-u', status: 'pending', shipments: { shipment_id: 'SHIP-U', origin: 'A', destination: 'B', total_weight: 1, estimated_cost: 1 } }),
        ])
        h.listJobTruckTypes.mockResolvedValue({ 'job-t': 'volvo_40ft' })
        h.listDriverDirectory.mockResolvedValue([{ driver_id: 'driver-1', name: 'Ravi Kumar', phone_last4: '4321' }])
        await mountPage()
        expect(text()).toContain('Volvo 40ft Container (25T)')
        expect(text()).not.toContain('volvo_40ft')
        expect(text()).toContain('Assigned: Ravi Kumar')
        expect(text()).not.toContain('Assigned: Driver assigned')
        expect(text()).not.toContain('driver-1')
    })

    it('a failed directory or truck-type lookup keeps the board: generic driver copy and no truck chip', async () => {
        h.list.mockResolvedValue([row({ id: 'job-f', status: 'accepted', driver_id: 'driver-1' })])
        h.listDriverDirectory.mockRejectedValue(new Error('down'))
        h.listJobTruckTypes.mockRejectedValue(new Error('down'))
        await mountPage()
        expect(text()).toContain('Assigned: Driver assigned')
        expect(text()).not.toContain('Truck type not set')
        expect(text()).not.toContain('Other truck type')
    })

    it('Assign Driver opens the modal, lists staffed trucks only, with ratings when present', async () => {
        h.list.mockResolvedValue([row({ id: 'job-a', status: 'accepted' })])
        h.getAssignableDrivers.mockResolvedValue([TRUCK_RAVI, TRUCK_MEENA, TRUCK_UNSTAFFED])
        await mountPage()
        await click(buttons(/Assign Driver/)[0])
        expect(h.getAssignableDrivers).toHaveBeenCalledTimes(1)
        expect(text()).toContain('Ravi Kumar')
        expect(text()).toContain('Eicher 14ft (4T) • RC-123')
        expect(text()).toContain('⭐ 4.9')
        expect(text()).toContain('Meena Singh')
        expect(text()).not.toContain('⭐ 0.0')
        expect(text()).not.toContain('Tata Ace (750 kg)')
        expect(text()).not.toContain('RC-789')
    })

    it('choosing a driver calls assignDriver(job, driver), toasts, closes the modal and refetches once', async () => {
        h.list.mockResolvedValue([row({ id: 'job-a', status: 'accepted' })])
        h.getAssignableDrivers.mockResolvedValue([TRUCK_RAVI])
        await mountPage()
        await click(buttons(/Assign Driver/)[0])
        await click(buttons(/Ravi Kumar/)[0])
        expect(h.assignDriver).toHaveBeenCalledTimes(1)
        expect(h.assignDriver).toHaveBeenCalledWith('job-a', 'driver-1')
        expect(h.holdTruck).toHaveBeenCalledTimes(1)
        expect(h.holdTruck).toHaveBeenCalledWith('job-a', TRUCK_RAVI.id)
        expect(h.toastSuccess).toHaveBeenCalledWith(
            'Ravi Kumar is assigned and the truck is held for 24 hours. The trip is in their driver app to accept.')
        expect(q('button[aria-label="Close assign driver dialog"]')).toBeNull()
        expect(h.list).toHaveBeenCalledTimes(2)
    })

    it('a refused truck hold keeps the assignment and says why the truck is not held', async () => {
        const { UserFacingError } = await import('../utils/userFacingError')
        h.holdTruck.mockRejectedValueOnce(new UserFacingError('That truck is already held for another trip in the next 24 hours.'))
        h.list.mockResolvedValue([row({ id: 'job-a', status: 'accepted' })])
        h.getAssignableDrivers.mockResolvedValue([TRUCK_RAVI])
        await mountPage()
        await click(buttons(/Assign Driver/)[0])
        await click(buttons(/Ravi Kumar/)[0])
        expect(h.assignDriver).toHaveBeenCalledTimes(1)
        expect(h.toastError).toHaveBeenCalledWith(
            'Driver assigned, but the truck is not held: That truck is already held for another trip in the next 24 hours.')
        expect(h.toastSuccess).toHaveBeenCalledWith('Ravi Kumar is assigned. The trip is in their driver app to accept.')
        expect(q('button[aria-label="Close assign driver dialog"]')).not.toBeNull()
        expect(buttons(/^Retry hold$/)).toHaveLength(1)
    })

    it('Retry hold retries only the hold, never the assignment', async () => {
        h.holdTruck.mockRejectedValueOnce(new Error('edge down'))
        h.list.mockResolvedValue([row({ id: 'job-a', status: 'accepted' })])
        h.getAssignableDrivers.mockResolvedValue([TRUCK_RAVI])
        await mountPage()
        await click(buttons(/Assign Driver/)[0])
        await click(buttons(/Ravi Kumar/)[0])
        await click(buttons(/^Retry hold$/)[0])
        expect(h.holdTruck).toHaveBeenCalledTimes(2)
        expect(h.assignDriver).toHaveBeenCalledTimes(1)
        expect(h.toastSuccess).toHaveBeenLastCalledWith('Ravi Kumar is assigned and the truck is held for 24 hours.')
        expect(q('button[aria-label="Close assign driver dialog"]')).toBeNull()
    })

    it('a refused assignment does not try to hold a truck', async () => {
        h.assignDriver.mockRejectedValueOnce(new Error('edge down'))
        h.list.mockResolvedValue([row({ id: 'job-a', status: 'accepted' })])
        h.getAssignableDrivers.mockResolvedValue([TRUCK_RAVI])
        await mountPage()
        await click(buttons(/Assign Driver/)[0])
        await click(buttons(/Ravi Kumar/)[0])
        expect(h.holdTruck).not.toHaveBeenCalled()
    })

    it('a refused assignment shows the database reason, not a generic failure', async () => {
        const { UserFacingError } = await import('../utils/userFacingError')
        h.assignDriver.mockRejectedValueOnce(
            new UserFacingError('The current driver has already accepted this trip, so it cannot be given to someone else.'),
        )
        h.list.mockResolvedValue([row({ id: 'job-a', status: 'accepted' })])
        h.getAssignableDrivers.mockResolvedValue([TRUCK_RAVI])
        await mountPage()
        await click(buttons(/Assign Driver/)[0])
        await click(buttons(/Ravi Kumar/)[0])
        expect(h.toastError).toHaveBeenCalledWith('The current driver has already accepted this trip, so it cannot be given to someone else.')
    })

    it('a failed assignment toasts and keeps the modal open for another try', async () => {
        h.assignDriver.mockRejectedValueOnce(new Error('edge down'))
        h.list.mockResolvedValue([row({ id: 'job-a', status: 'accepted' })])
        h.getAssignableDrivers.mockResolvedValue([TRUCK_RAVI])
        await mountPage()
        await click(buttons(/Assign Driver/)[0])
        await click(buttons(/Ravi Kumar/)[0])
        expect(h.toastError).toHaveBeenCalledWith('Failed to assign driver')
        expect(q('button[aria-label="Close assign driver dialog"]')).not.toBeNull()
        expect(text()).toContain('Ravi Kumar')
    })

    it('a failed assignable-drivers load toasts and shows the no-drivers copy', async () => {
        h.list.mockResolvedValue([row({ id: 'job-a', status: 'accepted' })])
        h.getAssignableDrivers.mockRejectedValueOnce(new Error('edge down'))
        await mountPage()
        await click(buttons(/Assign Driver/)[0])
        expect(h.toastError).toHaveBeenCalledWith('Failed to load drivers')
        expect(text()).toContain('No available drivers. Add drivers to your trucks first.')
    })

    it('an accepted job that already has a driver shows the assigned box instead of the assign action', async () => {
        h.list.mockResolvedValue([row({ id: 'job-a', status: 'accepted', driver_id: 'driver-9' })])
        await mountPage()
        expect(text()).toContain('Assigned: Driver assigned')
        expect(buttons(/Assign Driver/)).toHaveLength(0)
    })

    it('Track Live without a location: driver fallbacks, waiting copy, close aria-label, one initial fetch (OPS-4)', async () => {
        h.list.mockResolvedValue([row({ id: 'job-t', status: 'in_transit', driver_id: 'driver-1' })])
        await mountPage()
        await click(buttons(/Track Live/)[0])
        expect(text()).toContain('Live Tracking')
        expect(text()).toContain('Mumbai → Pune')
        expect(text()).toContain('Driver')
        expect(text()).toContain('Phone not available')
        expect(text()).toContain('Waiting for driver location...')
        expect(text()).toContain("Driver hasn't started sharing location yet")
        expect(q('button[aria-label="Close tracking dialog"]')).not.toBeNull()
        expect(q('[data-testid="map-view"]')).toBeNull()
        // OPS-4: only the polling effect fetches on open (the old double fetch is gone)
        expect(h.getDriverLatestLocation).toHaveBeenCalledTimes(1)
        expect(h.getDriverLatestLocation).toHaveBeenCalledWith('job-t')
    })

    it('Track Live when the location cannot be loaded shows the reason instead of waiting forever (OPS-4)', async () => {
        h.list.mockResolvedValue([row({ id: 'job-t', status: 'in_transit', driver_id: 'driver-1' })])
        h.getDriverLatestLocation.mockRejectedValue(new Error('Failed to load driver location'))
        await mountPage()
        await click(buttons(/Track Live/)[0])
        expect(q('[role="dialog"] [role="alert"]')?.textContent).toContain('Failed to load driver location')
        expect(text()).not.toContain('Waiting for driver location...')
    })

    it('Track Live with coordinates renders the map, the truck marker, the Live badge and the update time', async () => {
        h.list.mockResolvedValue([row({ id: 'job-t', status: 'in_transit', driver_id: 'driver-1' })])
        h.getDriverLatestLocation.mockResolvedValue({ lat: 19.07, lng: 72.87, updated_at: LOC_AT, speed_kmh: 42 })
        await mountPage()
        await click(buttons(/Track Live/)[0])
        const map = q('[data-testid="map-view"]')
        expect(map).not.toBeNull()
        expect(map?.textContent).toContain('driver:🚚')
        expect(map?.getAttribute('data-center')).toBe('19.07,72.87')
        expect(text()).toContain('● Live')
        expect(text()).toContain('Updated: ' + fmtLocClock(LOC_AT))
        expect(text()).not.toContain('Waiting for driver location...')
    })

    it('Confirm Delivery sends updateStatus(job, delivered), toasts and removes the in-transit actions', async () => {
        h.list.mockResolvedValue([row({ id: 'job-t', status: 'in_transit', driver_id: 'driver-1' })])
        await mountPage()
        await click(buttons(/Confirm Delivery/)[0])
        expect(h.updateStatus).toHaveBeenCalledTimes(1)
        expect(h.updateStatus).toHaveBeenCalledWith('job-t', 'delivered')
        expect(h.toastSuccess).toHaveBeenCalledWith('Job marked as delivered')
        expect(buttons(/Track Live/)).toHaveLength(0)
        expect(buttons(/Confirm Delivery/)).toHaveLength(0)
    })

    it('Create Job validates the fare: empty and zero fares toast and never call createJob', async () => {
        h.listAuthorizations.mockResolvedValue([AUTHORIZATION])
        await mountPage()
        expect(text()).toContain('Shipment ···' + AUTH_SHIPMENT_ID.slice(-8))
        expect(text()).toContain('Authorized ' + fmtAuthStamp(AUTH_AT))
        await click(buttons(/Create Job/)[0])
        expect(h.toastError).toHaveBeenCalledTimes(1)
        expect(h.toastError).toHaveBeenCalledWith('Enter a valid fare')
        await type(fareInput(), '0')
        await click(buttons(/Create Job/)[0])
        expect(h.toastError).toHaveBeenCalledTimes(2)
        expect(h.createJob).not.toHaveBeenCalled()
    })

    it('an authorized shipment shows its route, weight, pickup date and truck type so the agency can price it (BOOK-11)', async () => {
        h.listAuthorizations.mockResolvedValue([
            {
                ...AUTHORIZATION,
                reference: 'SHP-2026-0042',
                origin: 'Delhi',
                destination: 'Jaipur',
                total_weight: 1200,
                vehicle_type: 'tata_407',
                pickup_date: '2026-12-12',
                status: 'pending',
            },
        ])
        await mountPage()
        const row = q('[data-testid="authorization-details"]')
        expect(row?.textContent).toContain('SHP-2026-0042')
        expect(row?.textContent).toContain('Delhi to Jaipur')
        expect(row?.textContent).toContain('1,200 kg')
        expect(row?.textContent).toContain('Pickup 12 Dec')
        expect(row?.textContent).toContain('Tata 407')
    })

    it('Create Job success sends (shipment, numeric fare), toasts, refetches jobs and the authorizations (OPS-6)', async () => {
        h.listAuthorizations.mockResolvedValueOnce([AUTHORIZATION]).mockResolvedValue([])
        await mountPage()
        await type(fareInput(), '1500')
        await click(buttons(/Create Job/)[0])
        expect(h.createJob).toHaveBeenCalledTimes(1)
        expect(h.createJob).toHaveBeenCalledWith(AUTH_SHIPMENT_ID, 1500)
        expect(h.toastSuccess).toHaveBeenCalledWith('Dispatch job created!')
        expect(h.list).toHaveBeenCalledTimes(2)
        // OPS-6: the shipment that now has a job leaves the Authorized Shipments list
        expect(h.listAuthorizations).toHaveBeenCalledTimes(2)
        expect(fareInput()).toBeNull()
        expect(text()).toContain('No customer authorizations yet')
    })

    it('an already-existing job shows the info toast, skips the success toast, keeps the job board and reloads the authorizations', async () => {
        h.createJob.mockResolvedValue({ job: null, alreadyExists: true })
        h.listAuthorizations.mockResolvedValue([AUTHORIZATION])
        await mountPage()
        await type(fareInput(), '1500')
        await click(buttons(/Create Job/)[0])
        expect(h.toastPlain).toHaveBeenCalledTimes(1)
        expect(h.toastPlain).toHaveBeenCalledWith('A job already exists for this shipment.', { icon: 'ℹ️' })
        expect(h.toastSuccess).not.toHaveBeenCalled()
        expect(h.list).toHaveBeenCalledTimes(1)
        expect(h.listAuthorizations).toHaveBeenCalledTimes(2)
        expect(fareInput().value).toBe('')
    })

    it('SB003 on Create Job shows the dispatch-locked prompt instead of a toast and keeps the fare', async () => {
        h.createJob.mockRejectedValueOnce(sbError(SB003_ERROR))
        h.listAuthorizations.mockResolvedValue([AUTHORIZATION])
        await mountPage()
        await type(fareInput(), '1500')
        await click(buttons(/Create Job/)[0])
        expect(text()).toContain('Dispatch is locked')
        expect(h.toastError).not.toHaveBeenCalled()
        expect(fareInput().value).toBe('1500')
    })

    it('a thrown createJob error surfaces its message and keeps the typed fare', async () => {
        h.createJob.mockRejectedValueOnce(new Error('This shipment is no longer open for a new job.'))
        h.listAuthorizations.mockResolvedValue([AUTHORIZATION])
        await mountPage()
        await type(fareInput(), '1500')
        await click(buttons(/Create Job/)[0])
        expect(h.toastError).toHaveBeenCalledTimes(1)
        expect(h.toastError).toHaveBeenCalledWith('This shipment is no longer open for a new job.')
        expect(fareInput().value).toBe('1500')
    })

    it('accessibility hooks: per-shipment fare input label and labelled dialog close buttons', async () => {
        h.listAuthorizations.mockResolvedValue([AUTHORIZATION])
        h.list.mockResolvedValue([row({ id: 'job-a', status: 'accepted' })])
        h.getAssignableDrivers.mockResolvedValue([TRUCK_RAVI])
        await mountPage()
        expect(fareInput()).not.toBeNull()
        expect(fareInput().getAttribute('type')).toBe('number')
        await click(buttons(/Assign Driver/)[0])
        expect(q('button[aria-label="Close assign driver dialog"]')).not.toBeNull()
    })

    it('SB003 on assign driver shows the dispatch-locked prompt in the modal', async () => {
        h.assignDriver.mockRejectedValueOnce(sbError(SB003_ERROR))
        h.list.mockResolvedValue([row({ id: 'job-a', status: 'accepted' })])
        h.getAssignableDrivers.mockResolvedValue([TRUCK_RAVI])
        await mountPage()
        await click(buttons(/Assign Driver/)[0])
        await click(buttons(/Ravi Kumar/)[0])
        expect(text()).toContain('Dispatch is locked')
        expect(h.toastError).not.toHaveBeenCalled()
        expect(q('button[aria-label="Close assign driver dialog"]')).not.toBeNull()
    })

    it('disables Assign Driver with an explanation once dispatch is locked', async () => {
        h.list.mockResolvedValue([row({ id: 'job-a', status: 'accepted' })])
        await mountPage(gateFor('expired'))
        const b = buttons(/Assign Driver/)[0]
        expect(b.disabled).toBe(true)
        expect(b.title).toContain('dispatch is locked')
    })

})

describe('AgencyJobsPage accessibility', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        h.listAuthorizations.mockResolvedValue([])
        h.getAssignableDrivers.mockResolvedValue([TRUCK_RAVI])
    })

    it('the status filter is a named group whose active tab is exposed as pressed', async () => {
        h.list.mockResolvedValue([row({ id: 'job-a', status: 'pending' })])
        await mountPage()
        const group = q('[role="group"][aria-label="Filter jobs by status"]')
        expect(group).not.toBeNull()
        const pressed = Array.from(group!.querySelectorAll('button')).filter((b) => b.getAttribute('aria-pressed') === 'true')
        expect(pressed.map((b) => b.textContent?.trim())).toEqual(['All'])
        await click(buttons(/^Pending/)[0])
        const nowPressed = Array.from(group!.querySelectorAll('button')).filter((b) => b.getAttribute('aria-pressed') === 'true')
        expect(nowPressed.map((b) => b.textContent?.trim())).toEqual(['Pending(1)'])
    })

    it('Assign Driver is a labelled modal dialog, and closing it returns focus to the opener', async () => {
        h.list.mockResolvedValue([row({ id: 'job-a', status: 'accepted' })])
        await mountPage()
        const opener = buttons(/Assign Driver/)[0]
        opener.focus()
        await click(opener)
        const dialog = q('[role="dialog"]') as HTMLElement
        expect(dialog).not.toBeNull()
        expect(dialog.getAttribute('aria-modal')).toBe('true')
        expect(document.getElementById(dialog.getAttribute('aria-labelledby') as string)?.textContent).toBe('Assign Driver')
        await click(q('button[aria-label="Close assign driver dialog"]') as HTMLButtonElement)
        expect(q('[role="dialog"]')).toBeNull()
        expect(document.activeElement).toBe(opener)
    })

    it('Live Tracking is a labelled modal dialog', async () => {
        h.list.mockResolvedValue([row({ id: 'job-t', status: 'in_transit', driver_id: 'driver-1' })])
        await mountPage()
        await click(buttons(/Track Live/)[0])
        const dialog = q('[role="dialog"]') as HTMLElement
        expect(dialog.getAttribute('aria-modal')).toBe('true')
        expect(document.getElementById(dialog.getAttribute('aria-labelledby') as string)?.textContent).toBe('Live Tracking')
    })

    it('action buttons on job cards are at least 44px high', async () => {
        h.list.mockResolvedValue([row({ id: 'job-p', status: 'pending' })])
        await mountPage()
        for (const label of [/^Accept/, /^Decline/]) {
            expect(buttons(label)[0].className).toContain('min-h-[44px]')
        }
    })
})

describe('AgencyJobsPage suggested trucks', () => {
    const TRUCK_SUNITA: Row = {
        id: 'truck-4',
        vehicle_type: 'eicher_14ft',
        rc_number: 'RC-321',
        driver_id: 'driver-4',
        drivers: { id: 'driver-4', full_name: 'Sunita Devi', phone: '9000000001', rating: 4.2 },
    }
    const heavy = (weight: number) =>
        row({
            id: 'job-a',
            status: 'accepted',
            shipments: { shipment_id: 'SHIP-REF-1', origin: 'Mumbai', destination: 'Pune', total_weight: weight, estimated_cost: 999 },
        })

    beforeEach(() => {
        h.listJobTruckTypes.mockResolvedValue({ 'job-a': 'eicher_14ft' })
    })

    it('shows the top three suggested trucks with their reasons, ahead of the full list', async () => {
        h.list.mockResolvedValue([heavy(1200)])
        h.getAssignableDrivers.mockResolvedValue([TRUCK_RAVI, TRUCK_SUNITA, TRUCK_MEENA])
        await mountPage()
        await click(buttons(/Assign Driver/)[0])
        expect(q('section[aria-labelledby="suggested-trucks-title"]')?.textContent).toContain('Suggested trucks')
        expect(text()).toContain('Carries 30% of rated capacity (1,200 kg of 4,000 kg)')
        expect(text()).toContain('Only 30% loaded, so this truck is oversized for the load')
        expect(q('button[aria-label="Assign Ravi Kumar to this job"]')).not.toBeNull()
        expect(q('button[aria-label="Assign Sunita Devi to this job"]')).not.toBeNull()
        const suggested = q('section[aria-labelledby="suggested-trucks-title"]') as HTMLElement
        expect(suggested.querySelectorAll('ol > li').length).toBe(2)
        expect(suggested.textContent).toContain('1 not suggested')
    })

    it('a truck whose driver is on another active trip is not suggested, and says why (OPS-13)', async () => {
        h.list.mockResolvedValue([
            heavy(1200),
            row({
                id: 'job-busy',
                status: 'in_transit',
                driver_id: 'driver-1',
                shipments: { shipment_id: 'SHIP-BUSY', origin: 'Delhi', destination: 'Agra', total_weight: 500, estimated_cost: 1 },
            }),
        ])
        h.getAssignableDrivers.mockResolvedValue([TRUCK_RAVI, TRUCK_SUNITA])
        await mountPage()
        await click(buttons(/Assign Driver/)[0])
        expect(q('button[aria-label="Assign Ravi Kumar to this job"]')).toBeNull()
        expect(q('button[aria-label="Assign Sunita Devi to this job"]')).not.toBeNull()
        expect(text()).toContain('Ravi Kumar • RC-123: Already on job SHIP-BUSY')
    })

    it("re-assigning a job does not count that job's own driver as busy (OPS-13)", async () => {
        h.list.mockResolvedValue([row({ id: 'job-a', status: 'accepted', driver_id: 'driver-1', shipments: heavy(1200).shipments })])
        h.getAssignableDrivers.mockResolvedValue([TRUCK_RAVI])
        await mountPage()
        await click(buttons(/Assign Driver|Change driver/)[0])
        expect(q('button[aria-label="Assign Ravi Kumar to this job"]')).not.toBeNull()
    })

    it('a tata 407 that cannot carry the load is listed as not suggested, with the reason', async () => {
        h.list.mockResolvedValue([heavy(3000)])
        h.getAssignableDrivers.mockResolvedValue([TRUCK_RAVI, TRUCK_MEENA])
        await mountPage()
        await click(buttons(/Assign Driver/)[0])
        expect(text()).toContain('1 not suggested')
        expect(text()).toContain(
            'Meena Singh • RC-456: Vehicle type is Tata 407 (2.5T), the job needs Eicher 14ft (4T); Capacity 2,500 kg is below the 3,000 kg load'
        )
        expect(text()).not.toContain('tata_407')
    })

    it('Assign on a suggestion reuses assignDriver(job, driver), toasts and closes the modal', async () => {
        h.list.mockResolvedValue([heavy(1200)])
        h.getAssignableDrivers.mockResolvedValue([TRUCK_RAVI, TRUCK_SUNITA])
        await mountPage()
        await click(buttons(/Assign Driver/)[0])
        await click(q('button[aria-label="Assign Sunita Devi to this job"]') as HTMLButtonElement)
        expect(h.assignDriver).toHaveBeenCalledTimes(1)
        expect(h.assignDriver).toHaveBeenCalledWith('job-a', 'driver-4')
        expect(h.holdTruck).toHaveBeenCalledWith('job-a', TRUCK_SUNITA.id)
        expect(h.toastSuccess).toHaveBeenCalledWith(
            'Sunita Devi is assigned and the truck is held for 24 hours. The trip is in their driver app to accept.')
    })

    it('an order heavier than any truck explains the split instead of suggesting a single truck', async () => {
        h.list.mockResolvedValue([heavy(9000)])
        h.getAssignableDrivers.mockResolvedValue([TRUCK_RAVI, TRUCK_SUNITA])
        await mountPage()
        await click(buttons(/Assign Driver/)[0])
        expect(text()).toContain('No single truck can carry 9,000 kg')
        expect(text()).toContain('short by 1,000 kg')
        expect(q('button[aria-label="Assign Ravi Kumar to this job"]')).toBeNull()
    })

    it('a truck reserved over the job window is not suggested, and the reserved reason is shown', async () => {
        h.list.mockResolvedValue([heavy(1200)])
        const reserved: Row = { ...TRUCK_RAVI, reserved_windows: [{ start: JOB_AT, end: '2026-11-05T18:00:00Z' }] }
        h.getAssignableDrivers.mockResolvedValue([reserved, TRUCK_SUNITA])
        await mountPage()
        await click(buttons(/Assign Driver/)[0])
        expect(q('button[aria-label="Assign Ravi Kumar to this job"]')).toBeNull()
        expect(q('button[aria-label="Assign Sunita Devi to this job"]')).not.toBeNull()
        expect(text()).toContain('Already reserved')
    })

    it('a truck with a recorded payload is scored on that payload, not the printed tonnage', async () => {
        h.list.mockResolvedValue([heavy(1200)])
        const recorded: Row = { ...TRUCK_RAVI, payload_kg: 2000 }
        h.getAssignableDrivers.mockResolvedValue([recorded])
        await mountPage()
        await click(buttons(/Assign Driver/)[0])
        expect(text()).toContain('Carries 60% of rated capacity (1,200 kg of 2,000 kg)')
    })

    it('the caveat lists only what is still not checked', async () => {
        h.list.mockResolvedValue([heavy(1200)])
        h.getAssignableDrivers.mockResolvedValue([TRUCK_RAVI])
        await mountPage()
        await click(buttons(/Assign Driver/)[0])
        const caveat = (q('section[aria-labelledby="suggested-trucks-title"]') as HTMLElement).textContent ?? ''
        expect(caveat).not.toContain('PUC')
        expect(caveat).not.toContain('permit expiry')
        expect(caveat).toContain('live location')
        expect(caveat).not.toContain('Based on truck type')
    })

    it('shows a loading status while the suggestions are being fetched', async () => {
        h.list.mockResolvedValue([heavy(1200)])
        h.getAssignableDrivers.mockReturnValue(new Promise(() => {}))
        await mountPage()
        await click(buttons(/Assign Driver/)[0])
        expect(q('[role="status"]')?.textContent).toBe('Finding the best trucks...')
    })

    it('a failed load shows a role=alert with a Try again button that recovers the suggestions', async () => {
        h.list.mockResolvedValue([heavy(1200)])
        h.getAssignableDrivers.mockRejectedValueOnce(new Error('edge down')).mockResolvedValueOnce([TRUCK_RAVI])
        await mountPage()
        await click(buttons(/Assign Driver/)[0])
        expect(q('[role="alert"]')?.textContent).toContain('Could not load suggestions.')
        await click(buttons(/Try again/)[0])
        expect(h.getAssignableDrivers).toHaveBeenCalledTimes(2)
        expect(q('[role="alert"]')).toBeNull()
        expect(q('button[aria-label="Assign Ravi Kumar to this job"]')).not.toBeNull()
    })
})

describe('AgencyJobsPage Assign Driver dialog focus and keyboard', () => {
    const dialog = () => q('[role="dialog"][aria-labelledby="assign-driver-title"]') as HTMLElement | null
    const controls = () => Array.from(dialog()!.querySelectorAll<HTMLElement>('button:not([disabled])'))

    async function openAssign(): Promise<HTMLElement> {
        h.list.mockResolvedValue([row({ id: 'job-a', status: 'accepted' })])
        h.getAssignableDrivers.mockResolvedValue([TRUCK_RAVI, TRUCK_MEENA])
        await mountPage()
        const trigger = buttons(/Assign Driver/)[0] as HTMLElement
        trigger.focus()
        await click(trigger)
        return trigger
    }

    async function keydown(target: HTMLElement, key: string, shiftKey = false) {
        await act(async () => {
            target.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }))
        })
    }

    it('is a modal dialog and moves focus inside it when it opens', async () => {
        await openAssign()
        expect(dialog()).not.toBeNull()
        expect(dialog()!.getAttribute('aria-modal')).toBe('true')
        expect(dialog()!.contains(document.activeElement)).toBe(true)
    })

    it('Escape closes the dialog and returns focus to the Assign Driver button', async () => {
        const trigger = await openAssign()
        await keydown(document.activeElement as HTMLElement, 'Escape')
        expect(dialog()).toBeNull()
        expect(document.activeElement).toBe(trigger)
    })

    it('Tab and Shift+Tab stay inside the dialog at both ends', async () => {
        await openAssign()
        const items = controls()
        const first = items[0]
        const last = items[items.length - 1]
        last.focus()
        await keydown(last, 'Tab')
        expect(document.activeElement).toBe(first)
        await keydown(first, 'Tab', true)
        expect(document.activeElement).toBe(last)
        expect(dialog()!.contains(document.activeElement)).toBe(true)
    })
})

describe('AgencyJobsPage suggest trucks for all', () => {
    // Accepted job without a driver: the aggregate trigger for the plan.
    const heavy = (weight: number) =>
        row({
            id: 'job-a',
            status: 'accepted',
            shipments: { shipment_id: 'SHIP-REF-1', origin: 'Mumbai', destination: 'Pune', total_weight: weight, estimated_cost: 999 },
        })

    async function keydown(target: HTMLElement, key: string, shiftKey = false) {
        await act(async () => {
            target.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }))
        })
    }

    it('hides the button when no accepted job is waiting for a driver', async () => {
        h.list.mockResolvedValue([
            row({ id: 'job-p', status: 'pending' }),
            row({ id: 'job-d', status: 'accepted', driver_id: 'driver-1' }),
        ])
        await mountPage()
        expect(buttons(/Suggest trucks for all/)).toHaveLength(0)
    })

    it('opens a modal dialog listing one suggestion with the plan reasons and the caveat line', async () => {
        h.list.mockResolvedValue([heavy(1200)])
        h.getAssignableDrivers.mockResolvedValue([TRUCK_RAVI])
        await mountPage()
        const trigger = buttons(/Suggest trucks for all/)[0]
        expect(trigger).toBeTruthy()
        trigger.focus()
        await click(trigger)
        const dialog = q('[role="dialog"]') as HTMLElement
        expect(dialog.getAttribute('aria-modal')).toBe('true')
        expect(document.getElementById(dialog.getAttribute('aria-labelledby') as string)?.textContent).toBe('Suggested trucks for all jobs')
        expect(text()).toContain('Based on type, capacity, documents, reservations and current jobs. Distance is not considered.')
        expect(text()).toContain('Ravi Kumar')
        expect(text()).toContain('Eicher 14ft (4T) • RC-123')
        expect(text()).toContain('Carries 30% of rated capacity (1,200 kg of 4,000 kg)')
        expect(q('button[aria-label="Assign Ravi Kumar to SHIP-REF-1"]')).not.toBeNull()
        expect(h.getAssignableDrivers).toHaveBeenCalledTimes(1)
    })

    it('Assign on a suggestion calls assignDriver(job, driver) once, marks the row and keeps the dialog open', async () => {
        h.list.mockResolvedValue([heavy(1200)])
        h.getAssignableDrivers.mockResolvedValue([TRUCK_RAVI])
        await mountPage()
        await click(buttons(/Suggest trucks for all/)[0])
        await click(q('button[aria-label="Assign Ravi Kumar to SHIP-REF-1"]') as HTMLButtonElement)
        expect(h.assignDriver).toHaveBeenCalledTimes(1)
        expect(h.assignDriver).toHaveBeenCalledWith('job-a', 'driver-1', { expectUnassigned: true })
        expect(h.holdTruck).toHaveBeenCalledWith('job-a', TRUCK_RAVI.id)
        expect(text()).toContain('Assigned')
        expect(q('button[aria-label="Close suggested trucks dialog"]')).not.toBeNull()
        // mount, the job re-read before the write (finding 3), and the board refresh after success
        expect(h.list).toHaveBeenCalledTimes(3)
    })

    it('a failed row assignment shows the error next to the row and keeps the Assign button', async () => {
        h.assignDriver.mockRejectedValueOnce(new Error('edge down'))
        h.list.mockResolvedValue([heavy(1200)])
        h.getAssignableDrivers.mockResolvedValue([TRUCK_RAVI])
        await mountPage()
        await click(buttons(/Suggest trucks for all/)[0])
        await click(q('button[aria-label="Assign Ravi Kumar to SHIP-REF-1"]') as HTMLButtonElement)
        expect(h.assignDriver).toHaveBeenCalledTimes(1)
        expect(text()).toContain('Failed to assign driver')
        expect(q('button[aria-label="Assign Ravi Kumar to SHIP-REF-1"]')).not.toBeNull()
    })

    it('a row refused as job_already_assigned shows the refresh message with Refresh plan and no Assign button', async () => {
        h.assignDriver.mockRejectedValueOnce(new Error(JOB_ALREADY_ASSIGNED_MESSAGE))
        h.list.mockResolvedValue([heavy(1200)])
        h.getAssignableDrivers.mockResolvedValue([TRUCK_RAVI])
        await mountPage()
        await click(buttons(/Suggest trucks for all/)[0])
        await click(q('button[aria-label="Assign Ravi Kumar to SHIP-REF-1"]') as HTMLButtonElement)
        expect(h.assignDriver).toHaveBeenCalledWith('job-a', 'driver-1', { expectUnassigned: true })
        expect(text()).toContain('This job was just assigned by someone else. Refresh the plan.')
        expect(text()).not.toContain('Failed to assign driver')
        expect(buttons(/Refresh plan/)).toHaveLength(1)
        expect(q('button[aria-label="Assign Ravi Kumar to SHIP-REF-1"]')).toBeNull()
    })

    it('Escape closes the dialog and returns focus to the Suggest trucks for all button', async () => {
        h.list.mockResolvedValue([heavy(1200)])
        h.getAssignableDrivers.mockResolvedValue([TRUCK_RAVI])
        await mountPage()
        const trigger = buttons(/Suggest trucks for all/)[0]
        trigger.focus()
        await click(trigger)
        expect(q('[role="dialog"]')).not.toBeNull()
        await keydown(document.activeElement as HTMLElement, 'Escape')
        expect(q('[role="dialog"]')).toBeNull()
        expect(document.activeElement).toBe(trigger)
    })

    it('Tab and Shift+Tab stay inside the dialog at both ends', async () => {
        h.list.mockResolvedValue([heavy(1200)])
        h.getAssignableDrivers.mockResolvedValue([TRUCK_RAVI])
        await mountPage()
        await click(buttons(/Suggest trucks for all/)[0])
        const dialog = q('[role="dialog"][aria-labelledby="suggest-trucks-title"]') as HTMLElement
        const items = Array.from(dialog.querySelectorAll<HTMLElement>('button:not([disabled])'))
        const first = items[0]
        const last = items[items.length - 1]
        last.focus()
        await keydown(last, 'Tab')
        expect(document.activeElement).toBe(first)
        await keydown(first, 'Tab', true)
        expect(document.activeElement).toBe(last)
        expect(dialog.contains(document.activeElement)).toBe(true)
    })

    it('lists jobs no truck could take, with the plan reason', async () => {
        h.list.mockResolvedValue([heavy(9000)])
        h.getAssignableDrivers.mockResolvedValue([TRUCK_RAVI])
        await mountPage()
        await click(buttons(/Suggest trucks for all/)[0])
        expect(text()).toContain('No truck suggested')
        expect(text()).toContain('No single truck can carry 9,000 kg')
        expect(text()).toContain('short by 5,000 kg')
        expect(q('button[aria-label^="Assign "]')).toBeNull()
    })

    it('skips trucks whose driver already runs an active job and says so', async () => {
        h.list.mockResolvedValue([
            row({ id: 'job-busy', status: 'accepted', driver_id: 'driver-1' }),
            heavy(1200),
        ])
        h.getAssignableDrivers.mockResolvedValue([TRUCK_RAVI])
        await mountPage()
        await click(buttons(/Suggest trucks for all/)[0])
        expect(q('button[aria-label^="Assign "]')).toBeNull()
        expect(text()).toContain('Already on a job')
    })

    it('is disabled with an explanation once dispatch is locked', async () => {
        h.list.mockResolvedValue([heavy(1200)])
        await mountPage(gateFor('expired'))
        const b = buttons(/Suggest trucks for all/)[0] as HTMLButtonElement
        expect(b.disabled).toBe(true)
        expect(b.title).toContain('dispatch is locked')
    })

    const TRUCK_SUNITA_BULK: Row = {
        id: 'truck-4',
        vehicle_type: 'eicher_14ft',
        rc_number: 'RC-321',
        driver_id: 'driver-4',
        drivers: { id: 'driver-4', full_name: 'Sunita Devi', phone: '9000000001', rating: 4.2 },
    }

    // Finding 1: the bulk flow must carry the PUC and permit expiry it advertises.
    it('a truck whose PUC and permit expired two weeks ago is not offered Assign in the bulk plan', async () => {
        h.list.mockResolvedValue([heavy(1200)])
        const expired: Row = { ...TRUCK_RAVI, payload_kg: 3000, puc_expiry: '2026-10-23', permit_expiry: '2026-10-23' }
        h.getAssignableDrivers.mockResolvedValue([expired])
        await mountPage()
        await click(buttons(/Suggest trucks for all/)[0])
        expect(q('button[aria-label="Assign Ravi Kumar to SHIP-REF-1"]')).toBeNull()
        expect(text()).toContain('PUC expired on 2026-10-23')
        expect(text()).toContain('Permit expired on 2026-10-23')
    })

    // Finding 2: a job with no schedule is also checked against the plan instant (now).
    it('a truck reserved now or with an insurance expiry before now is excluded from the bulk plan, with reasons', async () => {
        vi.setSystemTime(new Date('2026-12-01T08:00:00Z'))
        h.list.mockResolvedValue([row({ id: 'job-a', status: 'accepted', created_at: '2026-11-25T12:00:00Z', shipments: heavy(1200).shipments })])
        const busyNow: Row = {
            ...TRUCK_RAVI,
            insurance_expiry: '2026-11-28',
            reserved_windows: [{ start: '2026-12-01T07:00:00Z', end: '2026-12-01T18:00:00Z' }],
        }
        h.getAssignableDrivers.mockResolvedValue([busyNow])
        await mountPage()
        await click(buttons(/Suggest trucks for all/)[0])
        expect(q('button[aria-label^="Assign "]')).toBeNull()
        expect(text()).toContain('Already reserved 2026-12-01T07:00:00.000Z')
        expect(text()).toContain('Insurance expires 2026-11-28, before the 2026-12-02 drop')
    })

    // Finding 3: a stale plan must never overwrite a job another dispatcher already assigned.
    it('Assign from a stale plan does not assign when the job now has a driver, and offers Refresh plan', async () => {
        h.list.mockResolvedValueOnce([heavy(1200)])
        h.getAssignableDrivers.mockResolvedValue([TRUCK_RAVI])
        await mountPage()
        await click(buttons(/Suggest trucks for all/)[0])
        h.list.mockResolvedValue([row({ id: 'job-a', status: 'accepted', driver_id: 'driver-9', shipments: heavy(1200).shipments })])
        await click(q('button[aria-label="Assign Ravi Kumar to SHIP-REF-1"]') as HTMLButtonElement)
        expect(h.assignDriver).not.toHaveBeenCalled()
        expect(text()).toContain('Already assigned, plan is out of date')
        expect(buttons(/^Refresh plan$/)).toHaveLength(1)
    })

    it('Refresh plan after a stale assign replans from the current jobs and drops the taken job', async () => {
        h.list.mockResolvedValueOnce([heavy(1200)])
        h.getAssignableDrivers.mockResolvedValue([TRUCK_RAVI])
        await mountPage()
        await click(buttons(/Suggest trucks for all/)[0])
        h.list.mockResolvedValue([row({ id: 'job-a', status: 'accepted', driver_id: 'driver-9', shipments: heavy(1200).shipments })])
        await click(q('button[aria-label="Assign Ravi Kumar to SHIP-REF-1"]') as HTMLButtonElement)
        await click(buttons(/^Refresh plan$/)[0])
        expect(text()).not.toContain('Already assigned, plan is out of date')
        expect(q('button[aria-label^="Assign "]')).toBeNull()
    })

    // Finding 4: a response from a closed dialog must not replace the plan of a reopened one.
    it('a driver list from a closed dialog is ignored when the reopened dialog has already loaded', async () => {
        h.list.mockResolvedValue([heavy(1200)])
        let resolveFirst: (value: unknown) => void = () => {}
        h.getAssignableDrivers
            .mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve }))
            .mockResolvedValueOnce([TRUCK_RAVI])
        await mountPage()
        await click(buttons(/Suggest trucks for all/)[0])
        await click(q('button[aria-label="Close suggested trucks dialog"]') as HTMLButtonElement)
        await click(buttons(/Suggest trucks for all/)[0])
        expect(q('button[aria-label="Assign Ravi Kumar to SHIP-REF-1"]')).not.toBeNull()
        await act(async () => {
            resolveFirst([TRUCK_SUNITA_BULK])
            await new Promise((r) => setTimeout(r, 0))
        })
        expect(q('button[aria-label="Assign Ravi Kumar to SHIP-REF-1"]')).not.toBeNull()
        expect(text()).not.toContain('Sunita Devi')
    })
})

describe('AgencyJobsPage driver trip OTPs (OPS-2)', () => {
    it('an accepted job with a driver and an in-transit job offer the trip OTPs; a pending or unassigned job does not', async () => {
        h.list.mockResolvedValue([
            row({ id: 'job-acc', status: 'accepted', driver_id: 'driver-9' }),
            row({ id: 'job-run', status: 'in_transit', driver_id: 'driver-9' }),
            row({ id: 'job-pen', status: 'pending' }),
            row({ id: 'job-open', status: 'accepted', driver_id: null }),
        ])
        await mountPage()
        expect(q('button[aria-controls="trip-codes-job-acc"]')).not.toBeNull()
        expect(q('button[aria-controls="trip-codes-job-run"]')).not.toBeNull()
        expect(q('button[aria-controls="trip-codes-job-pen"]')).toBeNull()
        expect(q('button[aria-controls="trip-codes-job-open"]')).toBeNull()
        expect(h.getTripCodes).not.toHaveBeenCalled()
    })

    it('opening the panel loads and shows the pickup and delivery OTPs of that job', async () => {
        h.getTripCodes.mockResolvedValue({
            state: 'ready', offerStatus: 'accepted', pickupOtp: '0427', deliveryOtp: '9150',
            pickupVerified: false, pickupLockedUntil: null, deliveryLockedUntil: null,
        })
        h.list.mockResolvedValue([row({ id: 'job-acc', status: 'accepted', driver_id: 'driver-9' })])
        await mountPage()
        await click(q('button[aria-controls="trip-codes-job-acc"]') as Element)
        await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
        expect(h.getTripCodes).toHaveBeenCalledWith('job-acc')
        expect(q('[data-testid="trip-code-pickup"]')?.textContent).toContain('0427')
        expect(q('[data-testid="trip-code-delivery"]')?.textContent).toContain('9150')
    })
})

describe('AgencyJobsPage driver offer status, Change driver and Cancel job (OPS-8)', () => {
    const LATER = '2026-11-07T09:00:00Z'
    const EARLIER = '2026-11-06T08:00:00Z'
    const assigned = () => row({ id: 'job-x', status: 'accepted', driver_id: 'driver-1' })

    it('a waiting offer shows that the driver has not accepted yet, with Change driver and Cancel job', async () => {
        h.list.mockResolvedValue([assigned()])
        h.getOfferStates.mockResolvedValue({ 'job-x': { driverId: 'driver-1', status: 'pending', expiresAt: LATER } })
        await mountPage()
        expect(h.getOfferStates).toHaveBeenCalledTimes(1)
        expect(text()).toContain('Waiting for the driver to accept')
        expect(buttons(/^Change driver$/)).toHaveLength(1)
        expect(buttons(/^Cancel job$/)).toHaveLength(1)
    })

    it('an accepted offer says so and offers Cancel job but not Change driver', async () => {
        h.list.mockResolvedValue([assigned()])
        h.getOfferStates.mockResolvedValue({ 'job-x': { driverId: 'driver-1', status: 'accepted', expiresAt: EARLIER } })
        await mountPage()
        expect(text()).toContain('Driver accepted')
        expect(buttons(/^Change driver$/)).toHaveLength(0)
        expect(buttons(/^Cancel job$/)).toHaveLength(1)
    })

    it('an offer past its time says the driver did not answer', async () => {
        h.list.mockResolvedValue([assigned()])
        h.getOfferStates.mockResolvedValue({ 'job-x': { driverId: 'driver-1', status: 'pending', expiresAt: EARLIER } })
        await mountPage()
        expect(text()).toContain('The driver did not answer in time')
        expect(buttons(/^Change driver$/)).toHaveLength(1)
    })

    it('a job whose last driver declined says so above Assign Driver', async () => {
        h.list.mockResolvedValue([row({ id: 'job-x', status: 'accepted', driver_id: null })])
        h.getOfferStates.mockResolvedValue({ 'job-x': { driverId: 'driver-1', status: 'declined', expiresAt: LATER } })
        await mountPage()
        expect(text()).toContain('The last driver declined')
        expect(buttons(/^Assign Driver$/)).toHaveLength(1)
    })

    it('Change driver opens the driver list and assigns the new driver to the same job', async () => {
        h.list.mockResolvedValue([assigned()])
        h.getOfferStates.mockResolvedValue({ 'job-x': { driverId: 'driver-1', status: 'pending', expiresAt: LATER } })
        h.getAssignableDrivers.mockResolvedValue([TRUCK_MEENA])
        await mountPage()
        await click(buttons(/^Change driver$/)[0])
        await click(buttons(/Meena Singh/)[0])
        expect(h.assignDriver).toHaveBeenCalledWith('job-x', 'driver-2')
        expect(h.getOfferStates).toHaveBeenCalledTimes(2)
    })

    it('Cancel job asks first; Keep job does nothing, and confirming cancels the job and reloads', async () => {
        h.list.mockResolvedValue([assigned()])
        h.getOfferStates.mockResolvedValue({ 'job-x': { driverId: 'driver-1', status: 'accepted', expiresAt: EARLIER } })
        await mountPage()
        await click(buttons(/^Cancel job$/)[0])
        expect(text()).toContain("Cancel this job? The driver's trip offer is withdrawn.")
        await click(buttons(/^Keep job$/)[0])
        expect(h.updateStatus).not.toHaveBeenCalled()
        expect(text()).not.toContain('Cancel this job?')
        await click(buttons(/^Cancel job$/)[0])
        await click(buttons(/^Yes, cancel job$/)[0])
        expect(h.updateStatus).toHaveBeenCalledWith('job-x', 'cancelled')
        expect(h.toastSuccess).toHaveBeenCalledWith('Job cancelled')
        expect(h.list).toHaveBeenCalledTimes(2)
    })

    it('a refused cancel shows the server reason', async () => {
        const { UserFacingError } = await import('../utils/userFacingError')
        h.updateStatus.mockRejectedValueOnce(new UserFacingError('The driver has already reached pickup or is on the road, so this job cannot be cancelled here.'))
        h.list.mockResolvedValue([assigned()])
        h.getOfferStates.mockResolvedValue({ 'job-x': { driverId: 'driver-1', status: 'accepted', expiresAt: EARLIER } })
        await mountPage()
        await click(buttons(/^Cancel job$/)[0])
        await click(buttons(/^Yes, cancel job$/)[0])
        expect(h.toastError).toHaveBeenCalledWith('The driver has already reached pickup or is on the road, so this job cannot be cancelled here.')
    })

    it('without dispatch rights both actions are disabled', async () => {
        h.list.mockResolvedValue([assigned()])
        h.getOfferStates.mockResolvedValue({ 'job-x': { driverId: 'driver-1', status: 'pending', expiresAt: LATER } })
        await mountPage(gateFor('expired'))
        expect((buttons(/^Change driver$/)[0] as HTMLButtonElement).disabled).toBe(true)
        expect((buttons(/^Cancel job$/)[0] as HTMLButtonElement).disabled).toBe(true)
    })

    it('a failed offer read keeps the card: driver name, no status line', async () => {
        h.list.mockResolvedValue([assigned()])
        h.getOfferStates.mockRejectedValue(new Error('down'))
        await mountPage()
        expect(text()).toContain('Assigned: Driver assigned')
        expect(text()).not.toContain('Waiting for the driver')
        expect(text()).not.toContain('Driver accepted')
    })
})

describe('AgencyJobsPage fare checks and repeat Assign taps', () => {
    it('a negative fare, more than 2 decimals or over 10,00,000 shows an inline message and never calls createJob', async () => {
        h.listAuthorizations.mockResolvedValue([AUTHORIZATION])
        await mountPage()
        await type(fareInput(), '-5')
        expect(text()).toContain('Fare cannot be negative.')
        await type(fareInput(), '12.345')
        expect(text()).toContain('Fare can have at most 2 decimal places.')
        await type(fareInput(), '1000001')
        expect(text()).toContain('Fare cannot be more than ₹10,00,000.')
        await click(buttons(/Create Job/)[0])
        expect(h.createJob).not.toHaveBeenCalled()
        expect(h.toastError).not.toHaveBeenCalled()
    })

    it('a fare with at most 2 decimals and at most 10,00,000 has no inline message and is sent as typed', async () => {
        h.listAuthorizations.mockResolvedValue([AUTHORIZATION])
        await mountPage()
        await type(fareInput(), '999999.99')
        expect(q('[role="alert"]')).toBeNull()
        await click(buttons(/Create Job/)[0])
        expect(h.createJob).toHaveBeenCalledWith(AUTH_SHIPMENT_ID, 999999.99)
    })

    it('a second Assign tap while the first assignment is running does not assign again', async () => {
        let resolveAssign: (value: unknown) => void = () => {}
        h.assignDriver.mockReturnValueOnce(new Promise((resolve) => { resolveAssign = resolve }))
        h.list.mockResolvedValue([row({ id: 'job-a', status: 'accepted' })])
        h.getAssignableDrivers.mockResolvedValue([TRUCK_RAVI])
        await mountPage()
        await click(buttons(/Assign Driver/)[0])
        const assign = buttons(/Ravi Kumar/)[0] as HTMLButtonElement
        await act(async () => {
            assign.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
            assign.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        })
        expect(h.assignDriver).toHaveBeenCalledTimes(1)
        await act(async () => {
            resolveAssign(undefined)
            await new Promise((r) => setTimeout(r, 0))
        })
        expect(h.toastSuccess).toHaveBeenCalledTimes(1)
    })
})
