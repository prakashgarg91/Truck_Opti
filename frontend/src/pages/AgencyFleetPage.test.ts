import { act } from 'react'
import { createElement } from 'react'
import type { ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Agency Fleet refresh (2f54d59c → screen cfafbe06, 2026-10-24) on top of the
// TO-144-D1 fleet foundation: the five operational states, the create-vehicle
// form fields, the labelled availability toggle, the single-refetch
// version-conflict toast and the richer document-expiry alert are pinned here
// against the mocked agencyFleetApi (RLS path, not the legacy Edge client).

const h = vi.hoisted(() => ({
    listVehicles: vi.fn(),
    createVehicle: vi.fn(),
    updateVehicle: vi.fn(),
    setPayload: vi.fn(),
    setService: vi.fn(),
    listFuelLogs: vi.fn(async (): Promise<{ truck_id: string; odometer_km: number }[]> => []),
    isAgencyDenial: vi.fn((e: unknown) => !!(e as { isDenial?: boolean })?.isDenial),
    toastError: vi.fn(),
    toastSuccess: vi.fn(),
}))

vi.mock('react-hot-toast', () => ({
    default: {
        error: h.toastError,
        success: h.toastSuccess,
    },
}))

vi.mock('../services/agencyPortalApi', () => ({
    agencyFleetApi: {
        listVehicles: h.listVehicles,
        createVehicle: h.createVehicle,
        updateVehicle: h.updateVehicle,
        setPayload: h.setPayload,
        setService: h.setService,
    },
    isAgencyDenial: h.isAgencyDenial,
}))

vi.mock('../services/agencyFleetCareApi', () => ({ agencyFleetCareApi: { listFuelLogs: h.listFuelLogs } }))

import AgencyFleetPage from './AgencyFleetPage'
import { useAuthStore } from '../stores/authStore'
import { UserFacingError } from '../utils/userFacingError'
import { withGate, gateFor, sbError, SB001_ERROR } from '../components/billing/testGate'
import type { BillingGate } from '../components/billing/BillingGate'

const VEHICLE = {
    id: 'veh-1',
    agency_id: 'agency-1',
    vehicle_type: 'bharatbenz_32ft',
    rc_number: 'MH12AB1234',
    insurance_expiry: '2027-01-15',
    fitness_expiry: '2026-11-05',
    permit_expiry: '2027-03-01',
    puc_expiry: null,
    payload_kg: 15000,
    body_length_m: 32,
    body_width_m: 8,
    body_height_m: 10,
    is_available: true,
    maintenance_blocked: false,
    maintenance_block_reason: null,
    maintenance_blocked_until: null,
    driver_id: null,
    notes: null,
    version: 3,
    created_at: '2026-10-01T00:00:00Z',
    updated_at: '2026-10-01T00:00:00Z',
}

let container: HTMLElement | null = null
let root: Root | null = null

async function mountPage(gate?: BillingGate): Promise<HTMLElement> {
    container = document.createElement('div')
    document.body.appendChild(container)
    const page = createElement(AgencyFleetPage) as ReactElement
    await act(async () => {
        root = createRoot(container as HTMLElement)
        root.render(createElement(MemoryRouter, null, gate ? withGate(page, gate) : page))
    })
    return container as HTMLElement
}

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
        if (predicate()) return
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 25))
        })
    }
    throw new Error(`timed out waiting for ${label}`)
}

function queryOne(selector: string): Element | null {
    return (container as HTMLElement).querySelector(selector)
}

function findButtons(matcher: RegExp): HTMLButtonElement[] {
    return Array.from((container as HTMLElement).querySelectorAll('button')).filter((b) =>
        matcher.test(b.textContent || '')
    )
}

async function clickButton(button: HTMLButtonElement): Promise<void> {
    await act(async () => {
        button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        await new Promise((resolve) => setTimeout(resolve, 0))
    })
}

function setInputValue(input: HTMLInputElement, value: string): void {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('AgencyFleetPage fleet foundation states and wiring', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        h.listVehicles.mockResolvedValue([VEHICLE])
        h.createVehicle.mockResolvedValue({
            ok: true,
            state: 'created',
            vehicle: { ...VEHICLE, rc_number: 'KA05EK1111' },
            version: 1,
        })
        h.updateVehicle.mockResolvedValue({
            ok: true,
            state: 'updated',
            vehicle: { ...VEHICLE, is_available: false },
            version: 4,
        })
    })

    afterEach(() => {
        // Tests that freeze the clock must not leak it: clearMocks/restoreMocks
        // in vitest.config.ts do not undo vi.useFakeTimers().
        vi.useRealTimers()
    })

    it('loading renders a busy status region with the fleet-loading hook', async () => {
        h.listVehicles.mockReturnValue(new Promise(() => {}))
        const view = await mountPage()

        const loading = view.querySelector('[data-testid="fleet-loading"]')
        expect(loading).not.toBeNull()
        expect(loading?.getAttribute('role')).toBe('status')
        expect(loading?.getAttribute('aria-busy')).toBe('true')
    })

    it('a loaded vehicle card shows status chip text, RC, payload/body dims, driver line and expiry alert', async () => {
        // Deterministic clock: AgencyFleetPage computes the countdown as
        // Math.ceil((new Date(expiry).getTime() - Date.now()) / 86400000)
        // (AgencyFleetPage.tsx:36,53), so freeze "now" at 2026-10-24T12:00:00Z —
        // fitness_expiry 2026-11-05 is then exactly 11.5 days out and Math.ceil
        // yields 12 regardless of the machine's local timezone or the hour the
        // suite runs. shouldAdvanceTime:true keeps real-time timers firing while
        // the clock is pinned, so the waitFor polling helper below still works.
        vi.useFakeTimers({ now: Date.parse('2026-10-24T12:00:00Z'), shouldAdvanceTime: true })
        await mountPage()

        await waitFor(() => queryOne('[data-testid="fleet-vehicle-card"]') !== null, 'vehicle card')
        const card = queryOne('[data-testid="fleet-vehicle-card"]') as HTMLElement
        expect(card.textContent || '').toContain('BharatBenz 32ft (15T)')
        expect(card.textContent || '').toContain('RC: MH12AB1234')
        expect(card.textContent || '').toContain('Payload: 15000kg')
        expect(card.textContent || '').toContain('Body: 32×8×10m')
        expect(card.textContent || '').toContain('Available')
        expect(card.textContent || '').toContain('Unassigned')
        // With the clock pinned at 2026-10-24T12:00:00Z, Fitness 2026-11-05 is
        // deterministically 12 days out: named alert, not a bare warning.
        expect(card.textContent || '').toContain('Fitness expires in 12 days')
        // All four document chips render with icons (svg) + label.
        for (const label of ['Insurance', 'Fitness', 'Permit', 'PUC']) {
            const chip = Array.from(card.querySelectorAll('div')).find((d) => d.textContent === `${label}` || (d.textContent || '').startsWith(label))
            expect(chip).toBeDefined()
            expect(chip?.querySelector('svg')).not.toBeNull()
        }
        const toggle = card.querySelector('button[aria-label="Mark BharatBenz 32ft (15T) (MH12AB1234) unavailable"]')
        expect(toggle).not.toBeNull()
    })

    it('an empty fleet renders the empty state', async () => {
        h.listVehicles.mockResolvedValue([])
        const view = await mountPage()

        await waitFor(() => queryOne('[data-testid="fleet-empty"]') !== null, 'empty state')
        expect(view.textContent || '').toContain('No vehicles added yet. Add your first truck to get started.')
    })

    it('a load failure renders the error alert and Retry refetches once', async () => {
        h.listVehicles.mockRejectedValueOnce(new Error('network down'))
        await mountPage()

        await waitFor(() => queryOne('[data-testid="fleet-error"]') !== null, 'error state')
        const error = queryOne('[data-testid="fleet-error"]') as HTMLElement
        expect(error.getAttribute('role')).toBe('alert')
        expect(error.textContent || '').toContain("We couldn't load your fleet.")

        h.listVehicles.mockResolvedValue([VEHICLE])
        const retry = findButtons(/Retry/)[0]
        await clickButton(retry)

        await waitFor(() => queryOne('[data-testid="fleet-vehicle-card"]') !== null, 'fleet after retry')
        expect(h.listVehicles).toHaveBeenCalledTimes(2)
    })

    it('a controlled agency denial renders the denied alert with the bounded message', async () => {
        // isAgencyDenial recognises the service's denial marker; the bounded
        // UserFacingError message is what the banner shows.
        h.listVehicles.mockRejectedValueOnce(
            Object.assign(new UserFacingError('Agency approval required.'), { isDenial: true })
        )
        await mountPage()

        await waitFor(() => queryOne('[data-testid="fleet-denied"]') !== null, 'denied state')
        const denied = queryOne('[data-testid="fleet-denied"]') as HTMLElement
        expect(denied.getAttribute('role')).toBe('alert')
        expect(denied.textContent || '').toContain('Agency approval required.')
    })

    it('the create form exposes all six labeled fields and submits through createVehicle', async () => {
        const view = await mountPage()

        await waitFor(() => queryOne('[data-testid="fleet-vehicle-card"]') !== null, 'fleet loaded')
        await clickButton(findButtons(/Add vehicle/)[0])

        await waitFor(() => queryOne('#fleet-rc-number') !== null, 'create form open')
        for (const id of ['fleet-vehicle-type', 'fleet-rc-number', 'fleet-insurance', 'fleet-fitness', 'fleet-permit', 'fleet-puc']) {
            const field = queryOne(`#${id}`)
            expect(field, `field #${id}`).not.toBeNull()
            const label = view.querySelector(`label[for="${id}"]`)
            expect(label, `label for #${id}`).not.toBeNull()
        }

        await act(async () => {
            setInputValue(queryOne('#fleet-rc-number') as HTMLInputElement, 'KA05EK1111')
            await new Promise((resolve) => setTimeout(resolve, 0))
        })
        // The submit button is the second "Add vehicle" (the first opens the form).
        await clickButton(findButtons(/Add vehicle/)[1])

        await waitFor(() => h.createVehicle.mock.calls.length === 1, 'createVehicle called')
        expect(h.createVehicle.mock.calls[0][0]).toMatchObject({ rc_number: 'KA05EK1111', vehicle_type: 'eicher_14ft' })
        await waitFor(() => h.toastSuccess.mock.calls.some((c) => c[0] === 'Vehicle added to fleet'), 'success toast')
        await waitFor(() => queryOne('#fleet-rc-number') === null, 'form closed after save')
        expect(h.listVehicles).toHaveBeenCalledTimes(2)
    })

    it('the RC number is sent without spaces or hyphens (OPS-16)', async () => {
        await mountPage()
        await waitFor(() => queryOne('[data-testid="fleet-vehicle-card"]') !== null, 'fleet loaded')
        await clickButton(findButtons(/Add vehicle/)[0])
        await waitFor(() => queryOne('#fleet-rc-number') !== null, 'create form open')
        await act(async () => {
            setInputValue(queryOne('#fleet-rc-number') as HTMLInputElement, 'ka 05 ek-1111')
            await new Promise((resolve) => setTimeout(resolve, 0))
        })
        await clickButton(findButtons(/Add vehicle/)[1])
        await waitFor(() => h.createVehicle.mock.calls.length === 1, 'createVehicle called')
        expect(h.createVehicle.mock.calls[0][0]).toMatchObject({ rc_number: 'KA05EK1111' })
    })

    it('an RC number that is not a registration number is refused before any request (OPS-16)', async () => {
        await mountPage()
        await waitFor(() => queryOne('[data-testid="fleet-vehicle-card"]') !== null, 'fleet loaded')
        await clickButton(findButtons(/Add vehicle/)[0])
        await waitFor(() => queryOne('#fleet-rc-number') !== null, 'create form open')
        await act(async () => {
            setInputValue(queryOne('#fleet-rc-number') as HTMLInputElement, 'RC-123')
            await new Promise((resolve) => setTimeout(resolve, 0))
        })
        await clickButton(findButtons(/Add vehicle/)[1])
        await waitFor(() => queryOne('#fleet-rc-error') !== null, 'rc error shown')
        expect(queryOne('#fleet-rc-error')?.textContent).toBe('Enter a valid vehicle number, like MH12AB1234')
        expect(queryOne('#fleet-rc-number')?.getAttribute('aria-invalid')).toBe('true')
        expect(h.createVehicle).not.toHaveBeenCalled()
    })

    it('an idempotent create replay surfaces the already-in-fleet copy', async () => {
        h.createVehicle.mockResolvedValue({ ok: true, state: 'idempotent_replay', vehicle: VEHICLE, version: 3 })
        await mountPage()

        await waitFor(() => queryOne('[data-testid="fleet-vehicle-card"]') !== null, 'fleet loaded')
        await clickButton(findButtons(/Add vehicle/)[0])
        await waitFor(() => queryOne('#fleet-rc-number') !== null, 'create form open')
        await act(async () => {
            setInputValue(queryOne('#fleet-rc-number') as HTMLInputElement, 'MH12AB1234')
            await new Promise((resolve) => setTimeout(resolve, 0))
        })
        await clickButton(findButtons(/Add vehicle/)[1])

        await waitFor(() => h.toastSuccess.mock.calls.some((c) => c[0] === 'This vehicle is already in your fleet'), 'replay copy')
    })

    it('the availability toggle runs the versioned RPC and toasts with the RC', async () => {
        await mountPage()

        await waitFor(() => queryOne('[data-testid="fleet-vehicle-card"]') !== null, 'fleet loaded')
        const toggle = queryOne('button[aria-label="Mark BharatBenz 32ft (15T) (MH12AB1234) unavailable"]') as HTMLButtonElement
        await clickButton(toggle)

        await waitFor(() => h.updateVehicle.mock.calls.length === 1, 'updateVehicle called')
        expect(h.updateVehicle.mock.calls[0]).toEqual(['veh-1', 3, { is_available: false }])
        await waitFor(
            () => h.toastSuccess.mock.calls.some((c) => c[0] === 'Vehicle MH12AB1234 marked unavailable'),
            'rc-named success toast'
        )
        // Single refetch after the command.
        expect(h.listVehicles).toHaveBeenCalledTimes(2)
    })

    it('a version conflict toasts the single-refetch message without retrying the command', async () => {
        h.updateVehicle.mockResolvedValue({ ok: false, error: 'version_conflict', currentVersion: 4 })
        await mountPage()

        await waitFor(() => queryOne('[data-testid="fleet-vehicle-card"]') !== null, 'fleet loaded')
        const toggle = queryOne('button[aria-label="Mark BharatBenz 32ft (15T) (MH12AB1234) unavailable"]') as HTMLButtonElement
        await clickButton(toggle)

        await waitFor(
            () => h.toastError.mock.calls.some((c) => c[0] === 'This vehicle was updated elsewhere. Showing the latest version.'),
            'conflict toast'
        )
        expect(h.updateVehicle).toHaveBeenCalledTimes(1)
        // Exactly one refetch — never an auto-retry loop (TO-144-D1 contract).
        expect(h.listVehicles).toHaveBeenCalledTimes(2)
    })

describe('AgencyFleetPage subscription guard', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        h.listVehicles.mockResolvedValue([VEHICLE])
    })

    it('SB001 on Add vehicle shows the limit prompt and no generic toast', async () => {
        h.createVehicle.mockRejectedValue(sbError(SB001_ERROR))
        await mountPage()
        await waitFor(() => queryOne('[data-testid="fleet-vehicle-card"]') !== null, 'fleet loaded')
        await clickButton(findButtons(/Add vehicle/)[0])
        await waitFor(() => queryOne('#fleet-rc-number') !== null, 'create form open')
        await act(async () => {
            setInputValue(queryOne('#fleet-rc-number') as HTMLInputElement, 'KA05EK2222')
            await new Promise((resolve) => setTimeout(resolve, 0))
        })
        await clickButton(findButtons(/Add vehicle/)[1])
        await waitFor(() => (container as HTMLElement).textContent!.includes('Plan limit reached'), 'limit prompt')
        expect(h.toastError).not.toHaveBeenCalled()
    })

    it('disables Add vehicle with an explanation while read-only', async () => {
        await mountPage(gateFor('grace'))
        await waitFor(() => queryOne('[data-testid="fleet-vehicle-card"]') !== null, 'fleet loaded')
        const add = findButtons(/Add vehicle/)[0]
        expect(add.disabled).toBe(true)
        expect(add.title).toContain('read-only')
    })
})

    describe('shared vehicle labels, search and status filter', () => {
        const FLEET = [
            { ...VEHICLE, id: 'veh-a', vehicle_type: 'volvo_40ft', rc_number: 'KA05EK1111', is_available: true, maintenance_blocked: false },
            { ...VEHICLE, id: 'veh-b', vehicle_type: 'eicher_14ft', rc_number: 'MH12ZZ9999', is_available: false, maintenance_blocked: false },
            { ...VEHICLE, id: 'veh-c', vehicle_type: 'tata_ace', rc_number: 'TN01QQ0001', is_available: true, maintenance_blocked: true },
            { ...VEHICLE, id: 'veh-d', vehicle_type: 'mystery_code', rc_number: 'GJ01XX0002', is_available: true, maintenance_blocked: false },
        ]

        const cards = () => Array.from(container?.querySelectorAll('[data-testid="fleet-vehicle-card"]') ?? [])
        const cardTexts = () => cards().map((c) => c.textContent || '')

        async function mountFleet(): Promise<void> {
            h.listVehicles.mockResolvedValue(FLEET)
            await mountPage()
            await waitFor(() => cards().length === 4, 'four vehicle cards')
        }

        function selectStatus(value: string): void {
            const select = queryOne('#fleet-status-filter') as HTMLSelectElement
            const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
            setter?.call(select, value)
            act(() => {
                select.dispatchEvent(new Event('change', { bubbles: true }))
            })
        }

        it('shows catalogue labels, never a raw vehicle code, and the add form lists the shared catalogue', async () => {
            await mountFleet()
            const text = container?.textContent || ''
            expect(text).toContain('Volvo 40ft Container (25T)')
            expect(text).toContain('Eicher 14ft (4T)')
            expect(text).toContain('Tata Ace (750 kg)')
            expect(text).toContain('Other truck type')
            for (const raw of ['volvo_40ft', 'eicher_14ft', 'tata_ace', 'mystery_code']) {
                expect(text).not.toContain(raw)
                expect(container?.innerHTML || '').not.toContain(`aria-label="Mark ${raw}`)
            }
            const mark = Array.from(container?.querySelectorAll('button[aria-label]') ?? [])
                .map((b) => b.getAttribute('aria-label') || '')
            expect(mark.some((label) => label.includes('Volvo 40ft Container (25T) (KA05EK1111)'))).toBe(true)

            await clickButton(findButtons(/^Add vehicle$/)[0])
            const optionTexts = Array.from(queryOne('#fleet-vehicle-type')?.querySelectorAll('option') ?? [])
                .map((o) => o.textContent || '')
            expect(optionTexts).toContain('Tata Ace (750 kg)')
            expect(optionTexts).toContain('Volvo 40ft Container (25T)')
            expect(optionTexts.some((t) => t.includes('volvo_40ft'))).toBe(false)
        })

        it('search matches the RC number or the vehicle label, case-insensitively, and reports no matches', async () => {
            await mountFleet()
            const input = queryOne('#fleet-search') as HTMLInputElement
            await act(async () => { setInputValue(input, 'eicher') })
            expect(cards()).toHaveLength(1)
            expect(cardTexts()[0]).toContain('MH12ZZ9999')

            await act(async () => { setInputValue(input, 'gj01') })
            expect(cards()).toHaveLength(1)
            expect(cardTexts()[0]).toContain('GJ01XX0002')

            await act(async () => { setInputValue(input, 'zzz-none') })
            expect(cards()).toHaveLength(0)
            expect(queryOne('[data-testid="fleet-no-matches"]')).not.toBeNull()

            await act(async () => { setInputValue(input, '') })
            expect(cards()).toHaveLength(4)
            expect(queryOne('[data-testid="fleet-no-matches"]')).toBeNull()
        })

        it('the status filter narrows the list to available, on-trip or maintenance trucks', async () => {
            await mountFleet()
            selectStatus('maintenance')
            expect(cards()).toHaveLength(1)
            expect(cardTexts()[0]).toContain('Tata Ace (750 kg)')

            selectStatus('on_trip')
            expect(cards()).toHaveLength(1)
            expect(cardTexts()[0]).toContain('MH12ZZ9999')

            selectStatus('available')
            expect(cards()).toHaveLength(2)

            selectStatus('all')
            expect(cards()).toHaveLength(4)
        })
    })
})

describe('AgencyFleetPage accessibility', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        h.listVehicles.mockResolvedValue([VEHICLE])
    })

    it('the vehicle grid is a named list whose cards are list items', async () => {
        await mountPage()
        await waitFor(() => queryOne('[data-testid="fleet-vehicle-card"]') !== null, 'fleet loaded')
        const list = queryOne('[role="list"][aria-label="Fleet vehicles"]')
        expect(list).not.toBeNull()
        expect(list?.querySelectorAll('[role="listitem"]')).toHaveLength(1)
    })

    it('the search and status filter fields have associated labels', async () => {
        const view = await mountPage()
        await waitFor(() => queryOne('[data-testid="fleet-vehicle-card"]') !== null, 'fleet loaded')
        for (const id of ['fleet-search', 'fleet-status-filter']) {
            expect(queryOne(`#${id}`), `field #${id}`).not.toBeNull()
            expect(view.querySelector(`label[for="${id}"]`), `label for #${id}`).not.toBeNull()
        }
    })

    it('the availability toggle has an accessible name that names the vehicle and RC number', async () => {
        await mountPage()
        await waitFor(() => queryOne('[data-testid="fleet-vehicle-card"]') !== null, 'fleet loaded')
        const toggle = findButtons(/Mark (Unavailable|Available)/)[0]
        expect(toggle.getAttribute('aria-label')).toContain(VEHICLE.rc_number)
    })
})

function setSelectValue(select: HTMLSelectElement, value: string): void {
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
    setter?.call(select, value)
    select.dispatchEvent(new Event('change', { bubbles: true }))
}

async function typeInto(selector: string, value: string): Promise<void> {
    await act(async () => {
        setInputValue(queryOne(selector) as HTMLInputElement, value)
        await new Promise((resolve) => setTimeout(resolve, 0))
    })
}

describe('AgencyFleetPage payload (OPS-1)', () => {
    const NO_PAYLOAD = { ...VEHICLE, id: 'veh-2', rc_number: 'DL01NP0001', vehicle_type: 'eicher_14ft', payload_kg: null, version: 5 }

    beforeEach(() => {
        vi.clearAllMocks()
        useAuthStore.setState({ user: null, isAgencyOwner: true, agencyScopes: [] })
        h.listVehicles.mockResolvedValue([NO_PAYLOAD])
        h.createVehicle.mockResolvedValue({ ok: true, state: 'created', vehicle: NO_PAYLOAD, version: 1 })
        h.setPayload.mockResolvedValue({ ok: true, state: 'updated', vehicle: { ...NO_PAYLOAD, payload_kg: 9000 }, version: 6 })
    })

    async function openAddForm(): Promise<void> {
        await waitFor(() => queryOne('[data-testid="fleet-vehicle-card"]') !== null, 'fleet loaded')
        await clickButton(findButtons(/Add vehicle/)[0])
        await waitFor(() => queryOne('#fleet-payload') !== null, 'payload field shown')
    }

    it('the add form has a required, labelled payload field prefilled from the picked model', async () => {
        const view = await mountPage()
        await openAddForm()
        const payload = queryOne('#fleet-payload') as HTMLInputElement
        expect(view.querySelector('label[for="fleet-payload"]')?.textContent).toMatch(/Payload \(kg\) \*/)
        expect(payload.required).toBe(true)
        expect(payload.value).toBe('4000')

        await act(async () => {
            setSelectValue(queryOne('#fleet-vehicle-type') as HTMLSelectElement, 'tata_ace')
            await new Promise((resolve) => setTimeout(resolve, 0))
        })
        expect((queryOne('#fleet-payload') as HTMLInputElement).value).toBe('750')

        await typeInto('#fleet-payload', '3800')
        await act(async () => {
            setSelectValue(queryOne('#fleet-vehicle-type') as HTMLSelectElement, 'eicher_17ft')
            await new Promise((resolve) => setTimeout(resolve, 0))
        })
        expect((queryOne('#fleet-payload') as HTMLInputElement).value).toBe('3800')
    })

    it('submits the payload in kg with the new truck', async () => {
        await mountPage()
        await openAddForm()
        await typeInto('#fleet-rc-number', 'KA05EK3333')
        await typeInto('#fleet-payload', '4250')
        await clickButton(findButtons(/Add vehicle/)[1])
        await waitFor(() => h.createVehicle.mock.calls.length === 1, 'createVehicle called')
        expect(h.createVehicle.mock.calls[0][0]).toMatchObject({ rc_number: 'KA05EK3333', vehicle_type: 'eicher_14ft', payload_kg: 4250 })
    })

    it('an empty or out-of-range payload blocks the add and says why', async () => {
        await mountPage()
        await openAddForm()
        await typeInto('#fleet-rc-number', 'KA05EK4444')
        await typeInto('#fleet-payload', '')
        await clickButton(findButtons(/Add vehicle/)[1])
        await waitFor(() => (queryOne('#fleet-payload-error')?.textContent ?? '') === 'Payload (kg) is required', 'required message')
        expect((queryOne('#fleet-payload') as HTMLInputElement).getAttribute('aria-invalid')).toBe('true')

        await typeInto('#fleet-payload', '70000')
        await clickButton(findButtons(/Add vehicle/)[1])
        await waitFor(() => /more than 60,000 kg/.test(queryOne('#fleet-payload-error')?.textContent ?? ''), 'upper bound message')
        expect(h.createVehicle).not.toHaveBeenCalled()
    })

    it('a truck without a payload says so and Edit payload saves through the versioned command', async () => {
        await mountPage()
        await waitFor(() => queryOne('[data-testid="fleet-vehicle-card"]') !== null, 'fleet loaded')
        expect(queryOne('[data-testid="fleet-payload-missing"]')?.textContent).toMatch(/Payload not set/)

        await clickButton(queryOne('button[aria-label="Edit payload of DL01NP0001"]') as HTMLButtonElement)
        await waitFor(() => queryOne('#fleet-edit-payload-veh-2') !== null, 'edit field shown')
        await typeInto('#fleet-edit-payload-veh-2', '9000')
        await clickButton(findButtons(/^Save payload$/)[0])

        await waitFor(() => h.setPayload.mock.calls.length === 1, 'setPayload called')
        expect(h.setPayload.mock.calls[0]).toEqual(['veh-2', 5, 9000])
        await waitFor(() => h.toastSuccess.mock.calls.some((c) => c[0] === 'Payload of DL01NP0001 set to 9000 kg'), 'success toast')
        expect(h.listVehicles).toHaveBeenCalledTimes(2)
    })

    it('Edit payload refuses an invalid value without calling the server', async () => {
        await mountPage()
        await waitFor(() => queryOne('[data-testid="fleet-vehicle-card"]') !== null, 'fleet loaded')
        await clickButton(queryOne('button[aria-label="Edit payload of DL01NP0001"]') as HTMLButtonElement)
        await waitFor(() => queryOne('#fleet-edit-payload-veh-2') !== null, 'edit field shown')
        await typeInto('#fleet-edit-payload-veh-2', '0')
        await clickButton(findButtons(/^Save payload$/)[0])
        await waitFor(() => (queryOne('#fleet-edit-payload-veh-2-error')?.textContent ?? '') === 'Payload must be more than 0 kg', 'error shown')
        expect(h.setPayload).not.toHaveBeenCalled()
    })

    it('a version conflict on Edit payload refetches once and says so', async () => {
        h.setPayload.mockResolvedValue({ ok: false, error: 'version_conflict', currentVersion: 6 })
        await mountPage()
        await waitFor(() => queryOne('[data-testid="fleet-vehicle-card"]') !== null, 'fleet loaded')
        await clickButton(queryOne('button[aria-label="Edit payload of DL01NP0001"]') as HTMLButtonElement)
        await waitFor(() => queryOne('#fleet-edit-payload-veh-2') !== null, 'edit field shown')
        await typeInto('#fleet-edit-payload-veh-2', '9000')
        await clickButton(findButtons(/^Save payload$/)[0])
        await waitFor(
            () => h.toastError.mock.calls.some((c) => c[0] === 'This vehicle was updated elsewhere. Showing the latest version.'),
            'conflict toast'
        )
        expect(h.setPayload).toHaveBeenCalledTimes(1)
        expect(h.listVehicles).toHaveBeenCalledTimes(2)
    })

    it('staff without the dispatcher or fleet manager scope get no Edit payload action', async () => {
        useAuthStore.setState({
            user: { id: 'u1', email: 'a@b.c', name: 'N', phone: null, phone_verified: false, google_linked: false, profile_picture: null, role: 'agency' },
            isAgencyOwner: false,
            agencyScopes: ['viewer'],
        })
        await mountPage()
        await waitFor(() => queryOne('[data-testid="fleet-vehicle-card"]') !== null, 'fleet loaded')
        expect(queryOne('button[aria-label="Edit payload of DL01NP0001"]')).toBeNull()

        await act(async () => {
            useAuthStore.setState({ agencyScopes: ['dispatcher'] })
            await new Promise((resolve) => setTimeout(resolve, 0))
        })
        expect(queryOne('button[aria-label="Edit payload of DL01NP0001"]')).not.toBeNull()
    })
})

describe('AgencyFleetPage service schedule (#137)', () => {
    const SCHEDULED = { ...VEHICLE, id: 'veh-9', rc_number: 'DL01SV0001', version: 7, service_interval_km: 20000, last_service_km: 100000 }

    beforeEach(() => {
        vi.clearAllMocks()
        useAuthStore.setState({ user: null, isAgencyOwner: true, agencyScopes: [] })
        h.listVehicles.mockResolvedValue([SCHEDULED])
        h.listFuelLogs.mockResolvedValue([
            { truck_id: 'veh-9', odometer_km: 110000 },
            { truck_id: 'veh-9', odometer_km: 120500 },
        ])
        h.setService.mockResolvedValue({ ok: true, state: 'updated', vehicle: SCHEDULED, version: 8 })
    })

    it('shows service overdue from the latest fuel-fill odometer', async () => {
        await mountPage()
        await waitFor(() => queryOne('[data-testid="fleet-service-due-veh-9"]') !== null, 'service line')
        expect(queryOne('[data-testid="fleet-service-due-veh-9"]')?.textContent).toBe('Service overdue: 500 km past the km limit')
    })

    it('still shows the fleet, without km, when fuel logs cannot be read', async () => {
        h.listFuelLogs.mockRejectedValue(new Error('offline'))
        await mountPage()
        await waitFor(() => queryOne('[data-testid="fleet-service-due-veh-9"]') !== null, 'service line')
        expect(queryOne('[data-testid="fleet-service-due-veh-9"]')?.textContent).toContain('add a fuel fill with the odometer')
    })

    it('saves the schedule through the versioned command and refuses a bad form without calling it', async () => {
        await mountPage()
        await waitFor(() => queryOne('button[aria-label="Service schedule of DL01SV0001"]') !== null, 'service button')
        await clickButton(queryOne('button[aria-label="Service schedule of DL01SV0001"]') as HTMLButtonElement)
        expect((queryOne('#fleet-service-veh-9-intervalKm') as HTMLInputElement).value).toBe('20000')

        await act(async () => {
            setInputValue(queryOne('#fleet-service-veh-9-intervalMonths') as HTMLInputElement, '6')
        })
        await clickButton(findButtons(/Save schedule/)[0])
        await waitFor(() => /last service date/.test(queryOne('#fleet-service-veh-9-error')?.textContent ?? ''), 'months needs a date')
        expect(h.setService).not.toHaveBeenCalled()

        await act(async () => {
            setInputValue(queryOne('#fleet-service-veh-9-lastServiceOn') as HTMLInputElement, '2026-10-01')
        })
        await clickButton(findButtons(/Save schedule/)[0])
        await waitFor(() => h.setService.mock.calls.length === 1, 'setService called')
        expect(h.setService.mock.calls[0]).toEqual(['veh-9', 7, { intervalKm: 20000, intervalMonths: 6, lastServiceOn: '2026-10-01', lastServiceKm: 100000 }])
        expect(h.toastSuccess).toHaveBeenCalledWith('Service schedule of DL01SV0001 saved')
        expect(h.listVehicles).toHaveBeenCalledTimes(2)
    })

    it('staff without the dispatcher or fleet manager scope get no Service schedule action', async () => {
        useAuthStore.setState({
            user: { id: 'u1', email: 'a@b.c', name: 'N', phone: null, phone_verified: false, google_linked: false, profile_picture: null, role: 'agency' },
            isAgencyOwner: false,
            agencyScopes: ['viewer'],
        })
        await mountPage()
        await waitFor(() => queryOne('[data-testid="fleet-vehicle-card"]') !== null, 'fleet loaded')
        expect(queryOne('button[aria-label="Service schedule of DL01SV0001"]')).toBeNull()
        expect(queryOne('[data-testid="fleet-service-due-veh-9"]')).not.toBeNull()
    })
})
