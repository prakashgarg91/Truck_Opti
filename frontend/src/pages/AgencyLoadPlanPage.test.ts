import { act } from 'react'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// TO-145 Load plan: loading / empty / denied / error states, picking orders and trucks,
// local proposal with capacity meters and unmet demand, save with one idempotency key
// per intent, approve with a supersede confirmation, stale_plan recovery, cancel.

const h = vi.hoisted(() => ({
    listDraftOrders: vi.fn(),
    listOrderLines: vi.fn(),
    listTrucks: vi.fn(),
    listPlans: vi.fn(),
    listSites: vi.fn(),
    listTariffs: vi.fn(),
    getPlanDetail: vi.fn(),
    savePlan: vi.fn(),
    approvePlan: vi.fn(),
    cancelPlan: vi.fn(),
    downloadCsvText: vi.fn(),
    downloadSheet: vi.fn(),
    toastError: vi.fn(),
    toastSuccess: vi.fn(),
    viewProps: [] as unknown[],
    viewThrows: false,
}))

// jsdom cannot draw WebGL, so the lazily loaded 3D view is a stub that records its props.
vi.mock('../components/LoadPlan3DView', async () => {
    const { createElement: el } = await vi.importActual<typeof import('react')>('react')
    return {
        default: (props: { title: string }) => {
            if (h.viewThrows) throw new Error('Failed to fetch dynamically imported module')
            h.viewProps.push(props)
            return el('div', { 'data-testid': 'loadplan-3d-stub' }, `3D view of ${props.title}`)
        },
    }
})

vi.mock('react-hot-toast', () => ({ default: { error: h.toastError, success: h.toastSuccess } }))
vi.mock('../utils/dataExport', () => ({ downloadCsvText: h.downloadCsvText, downloadSheet: h.downloadSheet }))
vi.mock('../utils/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('../services/agencyLoadPlansApi', async () => {
    const actual = await vi.importActual<typeof import('../services/agencyLoadPlansApi')>('../services/agencyLoadPlansApi')
    return {
        describeProblem: actual.describeProblem,
        agencyLoadPlansApi: {
            listDraftOrders: h.listDraftOrders,
            listOrderLines: h.listOrderLines,
            listTrucks: h.listTrucks,
            listPlans: h.listPlans,
            listSites: h.listSites,
            listTariffs: h.listTariffs,
            getPlanDetail: h.getPlanDetail,
            savePlan: h.savePlan,
            approvePlan: h.approvePlan,
            cancelPlan: h.cancelPlan,
        },
    }
})

import AgencyLoadPlanPage from './AgencyLoadPlanPage'
import { UserFacingError } from '../utils/userFacingError'
import { withGate, gateFor, sbError, SB003_ERROR } from '../components/billing/testGate'
import type { BillingGate } from '../components/billing/BillingGate'

const order = (id: string, ref: string) => ({
    id, client_order_ref: ref, status: 'draft', version: 1, created_at: '2026-11-10T00:00:00Z',
})
const line = (id: string, orderId: string, lineNo: number, quantity: number, wpu: number | null = 10, unit = 'carton') => ({
    id, order_id: orderId, line_no: lineNo, sku: 'SKU', description: null, quantity, unit,
    weight_per_unit_kg: wpu, pickup_site_id: 'a0000000-0000', drop_site_id: 'b0000000-0000', pickup_to: null,
    stackable: true, fragile: false,
})
const truck = (id: string, rc: string, payload: number | null, extra: Record<string, unknown> = {}) => ({
    id, vehicle_type: 'tata_407', rc_number: rc, payload_kg: payload, is_available: true, maintenance_blocked: false, ...extra,
})
const plan = (id: string, name: string, status: string, planVersion: number, version = 1) => ({
    id, name, status, plan_version: planVersion, version, approved_at: null, created_at: '2026-11-11T00:00:00Z',
})

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root | null = null
let container: HTMLElement | null = null

async function mountPage(gate?: BillingGate): Promise<HTMLElement> {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(gate ? withGate(createElement(AgencyLoadPlanPage), gate) : createElement(AgencyLoadPlanPage))
        await new Promise((r) => setTimeout(r, 0))
    })
    return container
}

beforeEach(() => {
    vi.clearAllMocks()
    // Order SO-1: 5 x 10 kg = 50 kg and 30 x 10 kg = 300 kg. Order SO-2: 100 x 10 kg = 1000 kg (too heavy for 500).
    h.listDraftOrders.mockResolvedValue([order('o-1', 'SO-1'), order('o-2', 'SO-2')])
    h.listOrderLines.mockResolvedValue([line('l-1', 'o-1', 1, 5), line('l-2', 'o-1', 2, 30), line('l-3', 'o-2', 1, 100)])
    h.listTrucks.mockResolvedValue([
        truck('t-1', 'MH01-1', 500),
        truck('t-2', 'MH01-2', 400),
        truck('t-3', 'MH01-3', 900, { maintenance_blocked: true }),
        truck('t-4', 'MH01-4', null),
    ])
    h.listPlans.mockResolvedValue([])
    h.listSites.mockResolvedValue([])
    h.listTariffs.mockResolvedValue([])
    h.getPlanDetail.mockResolvedValue({ loads: [], lines: [], unmet: [] })
    h.viewProps.length = 0
    h.viewThrows = false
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
    Array.from((container as HTMLElement).querySelectorAll('button')).find(
        (b) => re.test(b.textContent || '') || re.test(b.getAttribute('aria-label') || '')
    ) as HTMLButtonElement | undefined

async function click(b: Element | null | undefined) {
    await act(async () => {
        b!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        await new Promise((r) => setTimeout(r, 0))
    })
}

async function typeInto(el: HTMLInputElement, value: string) {
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(el, value)
        el.dispatchEvent(new Event('input', { bubbles: true }))
    })
}

const checkbox = (testid: string) => q(`[data-testid="${testid}"] input[type="checkbox"]`) as HTMLInputElement

async function pickAndPropose(orders = ['o-1'], trucks = ['t-1', 't-2']) {
    for (const id of orders) await click(checkbox(`loadplan-order-${id}`))
    for (const id of trucks) await click(checkbox(`loadplan-truck-${id}`))
    await click(button(/Propose plan/))
}

describe('AgencyLoadPlanPage', () => {
    it('shows a busy loading state before data arrives', async () => {
        h.listDraftOrders.mockReturnValue(new Promise(() => {}))
        await mountPage()
        expect(q('[data-testid="loadplan-loading"]')?.getAttribute('aria-busy')).toBe('true')
    })

    it('shows the denied state for a scope refusal', async () => {
        h.listPlans.mockRejectedValue(new UserFacingError('Your access scope does not allow this action.'))
        await mountPage()
        expect(q('[data-testid="loadplan-denied"]')).not.toBeNull()
    })

    it('shows an error alert with a single-refetch Retry', async () => {
        h.listDraftOrders.mockRejectedValueOnce(new UserFacingError('Failed to load orders'))
        await mountPage()
        expect(q('[role="alert"]')?.textContent).toContain('Failed to load orders')
        await click(button(/^Retry/))
        expect(h.listDraftOrders).toHaveBeenCalledTimes(2)
        expect(q('[role="alert"]')).toBeNull()
    })

    it('shows empty states for no orders, no trucks and no plans', async () => {
        h.listDraftOrders.mockResolvedValue([])
        h.listOrderLines.mockResolvedValue([])
        h.listTrucks.mockResolvedValue([])
        await mountPage()
        expect(q('[data-testid="loadplan-no-orders"]')).not.toBeNull()
        expect(q('[data-testid="loadplan-no-trucks"]')).not.toBeNull()
        expect(q('[data-testid="loadplan-empty"]')).not.toBeNull()
    })

    it('disables trucks that are blocked or have no payload, with the reason', async () => {
        await mountPage()
        expect(checkbox('loadplan-truck-t-3').disabled).toBe(true)
        expect(q('[data-testid="loadplan-truck-t-3"]')!.textContent).toContain('Blocked for maintenance')
        expect(checkbox('loadplan-truck-t-4').disabled).toBe(true)
        expect(q('[data-testid="loadplan-truck-t-4"]')!.textContent).toContain('No payload set')
        expect(checkbox('loadplan-truck-t-1').disabled).toBe(false)
    })

    it('asks for picks before proposing', async () => {
        await mountPage()
        await click(button(/Propose plan/))
        expect(q('[data-testid="loadplan-pick-message"]')?.textContent).toContain('Pick at least one')
        expect(q('[data-testid="loadplan-proposal"]')).toBeNull()
    })

    it('proposes loads with a capacity meter and unmet demand with reasons', async () => {
        await mountPage()
        await pickAndPropose(['o-1', 'o-2'], ['t-1', 't-2'])
        const proposal = q('[data-testid="loadplan-proposal"]')!
        // 350 kg of SO-1 on the smaller 400 kg truck: 87.5 %.
        const load = q('[data-testid="loadplan-load-t-2"]')!
        expect(load.textContent).toContain('350 kg of 400 kg')
        const meter = load.querySelector('[role="meter"]')!
        expect(meter.getAttribute('aria-valuenow')).toBe('87.5')
        expect(load.textContent).toContain('87.5% full')
        expect(load.textContent).toContain('Order SO-1 line 2')
        const unmet = q('[data-testid="loadplan-unmet"]')!.textContent!
        expect(unmet).toContain('Order SO-2 line 1')
        expect(unmet).toContain('Too heavy or too big for every selected truck')
        expect(proposal.textContent).toContain('Save draft')
    })

    it('shows the space the cartons take against the loadable part of the body', async () => {
        const sized = (id: string, ln: number, qty: number) => ({ ...line(id, 'o-1', ln, qty), length_m: 0.6, width_m: 0.4, height_m: 0.3 })
        h.listOrderLines.mockResolvedValue([sized('l-1', 1, 5), sized('l-2', 2, 30)])
        await mountPage()
        await pickAndPropose(['o-1'], ['t-1', 't-2'])
        // 35 cartons x 0.072 m3 = 2.52 m3; a Tata 407 body is 4.0 x 1.8 x 1.8 m, 85% loadable = 11.016 m3.
        const volume = q('[data-testid="loadplan-volume-t-2"]')!
        expect(volume.textContent).toContain('2.5 m³ of boxes in 11 m³ of loadable space')
        expect(volume.querySelector('[role="meter"]')!.getAttribute('aria-valuenow')).toBe('22.9')
    })

    it('shows no space figures when the lines carry no size', async () => {
        await mountPage()
        await pickAndPropose(['o-1'], ['t-1', 't-2'])
        expect(q('[data-testid="loadplan-volume-t-2"]')).toBeNull()
    })

    it('leaves out a unit longer than every picked body and uses a truck whose own body fits it', async () => {
        h.listOrderLines.mockResolvedValue([{ ...line('l-1', 'o-1', 1, 1, 50, 'piece'), length_m: 5, width_m: 0.2, height_m: 0.2 }])
        h.listTrucks.mockResolvedValue([
            truck('t-1', 'MH01-1', 500),
            truck('t-5', 'MH01-5', 500, { body_length_m: 6, body_width_m: 2, body_height_m: 2 }),
        ])
        await mountPage()
        await pickAndPropose(['o-1'], ['t-1'])
        expect(q('[data-testid="loadplan-unmet"]')!.textContent).toContain('Too heavy or too big for every selected truck')
        await click(checkbox('loadplan-truck-t-5'))
        await click(button(/Propose plan/))
        expect(q('[data-testid="loadplan-load-t-5"]')).not.toBeNull()
        expect(q('[data-testid="loadplan-unmet"]')).toBeNull()
    })

    it('names the pickup and drop sites of each load', async () => {
        h.listSites.mockResolvedValue([
            { id: 'a0000000-0000', agreement_id: 'ag-1', label: 'Chakan Plant', city: 'Pune' },
            { id: 'b0000000-0000', agreement_id: 'ag-1', label: 'Delhi', city: 'delhi' },
        ])
        await mountPage()
        await pickAndPropose(['o-1'], ['t-1', 't-2'])
        expect(q('[data-testid="loadplan-load-t-2"]')!.textContent).toContain('Chakan Plant, Pune to Delhi')
    })

    it('prices each load from the client rate card and totals the plan', async () => {
        h.listDraftOrders.mockResolvedValue([{ ...order('o-1', 'SO-1'), agreement_id: 'ag-1' }, { ...order('o-2', 'SO-2'), agreement_id: 'ag-1' }])
        h.listSites.mockResolvedValue([
            { id: 'a0000000-0000', agreement_id: 'ag-1', label: 'Chakan Plant', city: 'Pune' },
            { id: 'b0000000-0000', agreement_id: 'ag-1', label: 'Okhla DC', city: 'Delhi' },
        ])
        h.listTariffs.mockResolvedValue([
            { id: 'r-1', agreement_id: 'ag-1', origin_label: 'Pune', destination_label: 'Delhi', vehicle_type: 'tata_407',
              rate_basis: 'per_trip', rate_amount: 42000, effective_from: '2020-01-01', effective_to: null },
        ])
        await mountPage()
        await pickAndPropose(['o-1'], ['t-1', 't-2'])
        expect(q('[data-testid="loadplan-freight-t-2"]')!.textContent).toBe("Freight ₹42,000 from the client's rate card (per trip)")
        expect(q('[data-testid="loadplan-freight-total"]')!.textContent).toBe('Freight from rate cards: ₹42,000 excl. GST')
    })

    it('labels the freight total as excluding GST and counts the loads with no rate', async () => {
        h.listDraftOrders.mockResolvedValue([{ ...order('o-1', 'SO-1'), agreement_id: 'ag-1' }, { ...order('o-2', 'SO-2'), agreement_id: 'ag-2' }])
        h.listOrderLines.mockResolvedValue([line('l-1', 'o-1', 1, 5), line('l-2', 'o-1', 2, 30), line('l-3', 'o-2', 1, 48)])
        h.listSites.mockResolvedValue([
            { id: 'a0000000-0000', agreement_id: 'ag-1', label: 'Chakan Plant', city: 'Pune' },
            { id: 'b0000000-0000', agreement_id: 'ag-1', label: 'Okhla DC', city: 'Delhi' },
        ])
        h.listTariffs.mockResolvedValue([
            { id: 'r-1', agreement_id: 'ag-1', origin_label: 'Pune', destination_label: 'Delhi', vehicle_type: 'tata_407',
              rate_basis: 'per_trip', rate_amount: 42000, effective_from: '2020-01-01', effective_to: null },
        ])
        await mountPage()
        await pickAndPropose(['o-1', 'o-2'], ['t-1', 't-2'])
        const total = q('[data-testid="loadplan-freight-total"]')!.textContent
        expect(total).toBe('Freight from rate cards: ₹42,000 excl. GST for 1 of 2 loads; 1 load is not priced')
    })

    it('says when a load has no rate, and shows no total then', async () => {
        h.listDraftOrders.mockResolvedValue([{ ...order('o-1', 'SO-1'), agreement_id: 'ag-1' }])
        h.listSites.mockResolvedValue([
            { id: 'a0000000-0000', agreement_id: 'ag-1', label: 'Chakan Plant', city: 'Pune' },
            { id: 'b0000000-0000', agreement_id: 'ag-1', label: 'Okhla DC', city: 'Delhi' },
        ])
        h.listTariffs.mockResolvedValue([
            { id: 'r-1', agreement_id: 'ag-2', origin_label: 'Pune', destination_label: 'Delhi', vehicle_type: null,
              rate_basis: 'per_trip', rate_amount: 42000, effective_from: '2020-01-01', effective_to: null },
        ])
        await mountPage()
        await pickAndPropose(['o-1'], ['t-1', 't-2'])
        expect(q('[data-testid="loadplan-freight-t-2"]')!.textContent).toBe("No rate on the client's rate card for this route and truck")
        expect(q('[data-testid="loadplan-freight-total"]')).toBeNull()
    })

    it('shows no freight when the agency has no rate cards, and still plans when sites and rates fail to load', async () => {
        h.listSites.mockRejectedValue(new UserFacingError('Failed to load sites'))
        h.listTariffs.mockRejectedValue(new UserFacingError('Failed to load rates'))
        await mountPage()
        await pickAndPropose(['o-1'], ['t-1', 't-2'])
        expect(q('[role="alert"]')).toBeNull()
        expect(q('[data-testid="loadplan-load-t-2"]')!.textContent).toContain('Unnamed site to Unnamed site')
        expect(q('[data-testid="loadplan-freight-t-2"]')).toBeNull()
    })

    it('lists a line without a weight as left out', async () => {
        h.listOrderLines.mockResolvedValue([line('l-1', 'o-1', 1, 5, null, 'piece')])
        await mountPage()
        await pickAndPropose(['o-1'], ['t-1'])
        expect(q('[data-testid="loadplan-unmet"]')!.textContent).toContain('no weight is known')
        expect(q('[data-testid="loadplan-no-loads"]')).not.toBeNull()
        expect(button(/Save draft/)!.disabled).toBe(true)
    })

    it('saves with the name, whole lines and one key, reusing it after a failure, then refetches once', async () => {
        h.savePlan
            .mockRejectedValueOnce(new UserFacingError('Failed to save the plan'))
            .mockResolvedValueOnce({ ok: true, replay: false, planId: 'p-1', planVersion: 1, status: 'draft', version: 1 })
        await mountPage()
        await pickAndPropose(['o-1'], ['t-1', 't-2'])
        expect(button(/Save draft/)!.disabled).toBe(true)
        await typeInto(q('#plan-name') as HTMLInputElement, 'Mon run')
        await click(button(/Save draft/))
        expect(h.toastError).toHaveBeenCalledWith('Failed to save the plan')
        expect(h.listPlans).toHaveBeenCalledTimes(1)

        await click(button(/Save draft/))
        expect(h.savePlan.mock.calls[1][0].idempotencyKey).toBe(h.savePlan.mock.calls[0][0].idempotencyKey)
        expect(h.savePlan.mock.calls[1][0]).toMatchObject({
            name: 'Mon run',
            loads: [{ truckId: 't-2', lines: [{ orderLineId: 'l-1', quantity: 5 }, { orderLineId: 'l-2', quantity: 30 }] }],
            unmet: [],
        })
        expect(h.toastSuccess).toHaveBeenCalledWith('Plan "Mon run" saved as draft version 1')
        expect(h.listPlans).toHaveBeenCalledTimes(2)
        expect(q('[data-testid="loadplan-proposal"]')).toBeNull()
    })

    it('uses a fresh key for a new proposal and shows the typed refusal with its problems', async () => {
        h.savePlan.mockResolvedValue({
            ok: false, error: 'over_capacity', message: 'A load is heavier than its truck can carry. Reload and propose again.',
            problems: [{ code: 'over_capacity', index: 0, totalKg: 600, payloadKg: 400 }], orderLineIds: [],
        })
        await mountPage()
        await pickAndPropose(['o-1'], ['t-1', 't-2'])
        await typeInto(q('#plan-name') as HTMLInputElement, 'A')
        await click(button(/Save draft/))
        const msg = q('[data-testid="loadplan-save-message"]')!.textContent!
        expect(msg).toContain('heavier than its truck')
        expect(msg).toContain('Load 1 is over capacity: 600 kg on a truck that carries 400 kg.')
        await click(button(/Save draft/))
        expect(h.savePlan.mock.calls[1][0].idempotencyKey).not.toBe(h.savePlan.mock.calls[0][0].idempotencyKey)
    })

    it('shows plans with version and status chips and loads plan details on demand', async () => {
        h.listPlans.mockResolvedValue([
            plan('p-1', 'Mon', 'approved', 1),
            plan('p-2', 'Mon', 'superseded', 0),
            plan('p-3', 'Tue', 'draft', 2),
            plan('p-4', 'Wed', 'cancelled', 1),
        ])
        h.getPlanDetail.mockResolvedValue({
            loads: [{ id: 'pl-1', plan_id: 'p-1', truck_id: 't-1', total_kg: 350, utilization_pct: 70 }],
            lines: [{ id: 'x-1', load_id: 'pl-1', plan_id: 'p-1', order_line_id: 'l-1', quantity: 5 }],
            unmet: [{ id: 'u-1', plan_id: 'p-1', order_line_id: 'l-3', reason: 'no_truck' }],
        })
        await mountPage()
        expect(q('[data-testid="loadplan-plan-p-1"]')!.textContent).toContain('Approved')
        expect(q('[data-testid="loadplan-plan-p-1"]')!.textContent).toContain('Version 1')
        expect(q('[data-testid="loadplan-plan-p-2"]')!.textContent).toContain('Superseded')
        expect(q('[data-testid="loadplan-plan-p-3"]')!.textContent).toContain('Draft')
        expect(q('[data-testid="loadplan-plan-p-4"]')!.textContent).toContain('Cancelled')
        // Only draft plans can be approved; cancelled ones have no actions.
        expect(q('[data-testid="loadplan-plan-p-4"]')!.textContent).not.toContain('Cancel plan')
        expect(q('[data-testid="loadplan-plan-p-2"]')!.textContent).not.toContain('Approve')

        await click(q('[data-testid="loadplan-plan-p-1"] button[aria-expanded]'))
        expect(h.getPlanDetail).toHaveBeenCalledWith('p-1')
        const detail = q('[data-testid="loadplan-detail-p-1"]')!.textContent!
        expect(detail).toContain('Order SO-1 line 1')
        expect(detail).toContain('No free truck was left for this route')
    })

    it('confirms approval, says it supersedes the earlier approved plan of the same name, then approves', async () => {
        h.listPlans.mockResolvedValue([plan('p-1', 'Mon', 'approved', 1, 2), plan('p-2', 'Mon', 'draft', 2, 1)])
        h.approvePlan.mockResolvedValue({ ok: true, state: 'approved', version: 2 })
        await mountPage()
        await click(button(/Approve Mon version 2/))
        expect(h.approvePlan).not.toHaveBeenCalled()
        expect(q('[data-testid="loadplan-confirm-p-2"]')!.textContent).toContain('supersedes the earlier approved plan of the same name (version 1)')
        await click(button(/Confirm approval/))
        expect(h.approvePlan).toHaveBeenCalledWith('p-2', 1)
        expect(h.toastSuccess).toHaveBeenCalledWith('Plan "Mon" approved')
        expect(h.listPlans).toHaveBeenCalledTimes(2)
    })

    it('says approval puts jobs on the Jobs page, cancels the old plan\'s unassigned jobs, and counts the jobs made', async () => {
        h.listPlans.mockResolvedValue([plan('p-1', 'Mon', 'approved', 1, 2), plan('p-2', 'Mon', 'draft', 2, 1)])
        h.approvePlan.mockResolvedValue({ ok: true, state: 'approved', version: 2, jobsCreated: 3 })
        await mountPage()
        await click(button(/Approve Mon version 2/))
        const confirm = q('[data-testid="loadplan-confirm-p-2"]')!
        expect(confirm.textContent).toContain('its jobs that have no driver yet are cancelled')
        const jobsNote = q('[data-testid="loadplan-approve-jobs-p-2"]')!
        expect(jobsNote.textContent).toContain('one job per truck')
        expect(jobsNote.querySelector('a')!.getAttribute('href')).toBe('/agency/jobs')
        await click(button(/Confirm approval/))
        expect(h.toastSuccess).toHaveBeenCalledWith('Plan "Mon" approved. 3 jobs are on the Jobs page.')
    })

    it('says so when approval made no jobs, and uses the singular for one job', async () => {
        h.listPlans.mockResolvedValue([plan('p-2', 'Mon', 'draft', 1), plan('p-3', 'Tue', 'draft', 1)])
        h.approvePlan.mockResolvedValueOnce({ ok: true, state: 'approved', version: 2, jobsCreated: 0 })
        h.approvePlan.mockResolvedValueOnce({ ok: true, state: 'approved', version: 2, jobsCreated: 1 })
        await mountPage()
        await click(button(/Approve Mon/))
        await click(button(/Confirm approval/))
        expect(h.toastSuccess).toHaveBeenCalledWith('Plan "Mon" approved. No jobs were created because no load has a truck.')
        await click(button(/Approve Tue/))
        await click(button(/Confirm approval/))
        expect(h.toastSuccess).toHaveBeenCalledWith('Plan "Tue" approved. 1 job is on the Jobs page.')
    })

    it('warns that cancelling an approved plan cancels its unassigned jobs, and shows jobs_started', async () => {
        h.listPlans.mockResolvedValue([plan('p-1', 'Mon', 'approved', 1, 3)])
        h.cancelPlan.mockResolvedValue({
            ok: false, error: 'jobs_started', message: 'A job from this plan already has a driver or is on the road. Cancel that job on the Jobs page first.', problems: [], orderLineIds: [],
        })
        await mountPage()
        await click(button(/Cancel Mon version 1/))
        expect(q('[data-testid="loadplan-confirm-p-1"]')!.textContent).toContain('Its jobs that have no driver yet are cancelled too.')
        await click(button(/Confirm cancel/))
        expect(q('[data-testid="loadplan-notice-p-1"]')!.textContent).toContain('already has a driver or is on the road')
    })

    it('does not mention jobs when cancelling a draft', async () => {
        h.listPlans.mockResolvedValue([plan('p-2', 'Mon', 'draft', 1)])
        await mountPage()
        await click(button(/Cancel Mon/))
        expect(q('[data-testid="loadplan-confirm-p-2"]')!.textContent).not.toContain('jobs')
    })

    it('says nothing is replaced when no earlier plan of the name is approved, and Escape closes the confirm step', async () => {
        h.listPlans.mockResolvedValue([plan('p-2', 'Mon', 'draft', 1)])
        await mountPage()
        await click(button(/Approve Mon/))
        const confirm = q('[data-testid="loadplan-confirm-p-2"]')!
        expect(confirm.textContent).toContain('No earlier approved plan of this name will be replaced')
        await act(async () => {
            confirm.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        })
        expect(q('[data-testid="loadplan-confirm-p-2"]')).toBeNull()
    })

    it('lists the offending lines on stale_plan and re-proposes from refreshed data', async () => {
        h.listPlans.mockResolvedValue([plan('p-2', 'Mon', 'draft', 1)])
        h.approvePlan.mockResolvedValue({
            ok: false, error: 'stale_plan', message: 'Orders or trucks changed since this plan was saved. Propose the plan again.',
            problems: [{ code: 'order_cancelled', orderLineId: 'l-2' }], orderLineIds: ['l-2'],
        })
        await mountPage()
        await pickAndPropose(['o-1'], ['t-1', 't-2'])
        await click(button(/Approve Mon/))
        await click(button(/Confirm approval/))
        const notice = q('[data-testid="loadplan-notice-p-2"]')!
        expect(notice.textContent).toContain('changed since this plan was saved')
        expect(q('[data-testid="loadplan-stale-lines-p-2"]')!.textContent).toContain('Order SO-1 line 2')

        // The order was cancelled meanwhile: the refreshed data no longer has SO-1 line 2's order.
        h.listDraftOrders.mockResolvedValue([order('o-1', 'SO-1')])
        h.listOrderLines.mockResolvedValue([line('l-1', 'o-1', 1, 5)])
        const callsBefore = h.listDraftOrders.mock.calls.length
        await click(button(/Refresh and propose again/))
        expect(h.listDraftOrders).toHaveBeenCalledTimes(callsBefore + 1)
        const proposal = q('[data-testid="loadplan-proposal"]')!.textContent!
        expect(proposal).toContain('50 kg')
        expect(proposal).not.toContain('line 2')
        expect(q('[data-testid="loadplan-notice-p-2"]')).toBeNull()
    })

    it('explains a version conflict in plain language', async () => {
        h.listPlans.mockResolvedValue([plan('p-2', 'Mon', 'draft', 1)])
        h.approvePlan.mockResolvedValue({
            ok: false, error: 'version_conflict', message: 'This plan changed. Reload to continue.', problems: [], orderLineIds: [], currentVersion: 4,
        })
        await mountPage()
        await click(button(/Approve Mon/))
        await click(button(/Confirm approval/))
        expect(q('[data-testid="loadplan-notice-p-2"]')!.textContent).toContain('This plan changed')
        expect(button(/Refresh and propose again/)).toBeUndefined()
    })

    it('cancels only after a confirm step and shows has_consignments', async () => {
        h.listPlans.mockResolvedValue([plan('p-1', 'Mon', 'approved', 1, 3)])
        h.cancelPlan.mockResolvedValue({
            ok: false, error: 'has_consignments', message: 'A GR was already created for an order in this plan, so it cannot be cancelled.', problems: [], orderLineIds: [],
        })
        await mountPage()
        await click(button(/Cancel Mon version 1/))
        expect(h.cancelPlan).not.toHaveBeenCalled()
        await click(button(/Confirm cancel/))
        expect(h.cancelPlan).toHaveBeenCalledWith('p-1', 3)
        expect(q('[data-testid="loadplan-notice-p-1"]')!.textContent).toContain('GR was already created')
    })

    it('disables actions while a request is in flight', async () => {
        h.listPlans.mockResolvedValue([plan('p-2', 'Mon', 'draft', 1), plan('p-3', 'Tue', 'draft', 1)])
        let release: (v: unknown) => void = () => {}
        h.approvePlan.mockReturnValue(new Promise((r) => { release = r }))
        await mountPage()
        await click(button(/Approve Mon/))
        await click(button(/Confirm approval/))
        expect(text()).toContain('Approving…')
        expect(button(/Approve Tue/)!.disabled).toBe(true)
        await act(async () => {
            release({ ok: true, state: 'approved', version: 2 })
            await new Promise((r) => setTimeout(r, 0))
        })
    })

    it('SB003 on approve shows the dispatch-locked prompt and closes the confirm', async () => {
        h.listPlans.mockResolvedValue([plan('p-2', 'Mon', 'draft', 2, 1)])
        h.approvePlan.mockRejectedValue(sbError(SB003_ERROR))
        await mountPage()
        await click(button(/Approve Mon version 2/))
        await click(button(/Confirm approval/))
        expect(q('[role="alert"]')?.textContent).toContain('Dispatch is locked')
        expect(h.toastError).not.toHaveBeenCalled()
    })

    it('disables Approve with an explanation once dispatch is locked', async () => {
        h.listPlans.mockResolvedValue([plan('p-2', 'Mon', 'draft', 2, 1)])
        await mountPage(gateFor('expired'))
        const b = button(/Approve Mon version 2/)!
        expect(b.disabled).toBe(true)
        expect(b.title).toContain('dispatch is locked')
    })


    it('truck choices and proposal loads show the vehicle label with the RC number, never the raw code or a site id', async () => {
        await mountPage()
        expect(text()).toContain('Tata 407 (2.5T) · MH01-1')
        expect(text()).not.toContain('tata_407')
        await pickAndPropose(['o-1'], ['t-2'])
        const load = q('[data-testid="loadplan-load-t-2"]')!
        expect(load.textContent).toContain('Tata 407 (2.5T) · MH01-2')
        expect(text()).not.toMatch(/Site [0-9a-f]{8}/)
        expect(text()).not.toMatch(/Order line [0-9a-f]{8}/)
    })
})

describe('AgencyLoadPlanPage accessibility', () => {
    it('the order, truck and saved-plan lists are named by their section headings', async () => {
        await mountPage()
        expect(q('ul[aria-labelledby="lp-orders"]')).not.toBeNull()
        expect(q('ul[aria-labelledby="lp-trucks"]')).not.toBeNull()
        expect(document.getElementById('lp-orders')?.textContent).toContain('Draft orders to plan')
        expect(document.getElementById('lp-trucks')?.textContent).toContain('Vehicles to use')
    })

    it('the plan name field is labelled and its hint is linked', async () => {
        await mountPage()
        await pickAndPropose()
        const input = q('#plan-name') as HTMLInputElement
        expect(input).not.toBeNull()
        expect(document.querySelector('label[for="plan-name"]')).not.toBeNull()
        expect(input.getAttribute('aria-describedby')).toBe('plan-name-hint')
    })

    it('the capacity meter exposes its value as text, not colour alone', async () => {
        await mountPage()
        await pickAndPropose()
        const meter = q('[role="meter"]') as HTMLElement
        expect(meter).not.toBeNull()
        expect(meter.getAttribute('aria-valuetext')).toMatch(/% full$/)
    })

    it('downloads the proposed plan as a dispatch sheet in Excel and CSV', async () => {
        h.downloadSheet.mockResolvedValue(undefined)
        await mountPage()
        await pickAndPropose(['o-1', 'o-2'])
        expect(q('[data-testid="loadplan-export"]')).not.toBeNull()

        await click(button(/Download Excel/))
        expect(h.downloadSheet).toHaveBeenCalledTimes(1)
        const [header, rows, filename, sheet] = h.downloadSheet.mock.calls[0]
        expect(header[0]).toBe('Load')
        expect(sheet).toBe('Dispatch plan')
        expect(filename).toMatch(/^load-plan-.*\d{4}-\d{2}-\d{2}\.xlsx$/)
        const placed = (rows as unknown[][]).filter((r) => r[0] !== '')
        expect(placed.map((r) => `${r[4]}/${r[5]}`).sort()).toEqual(['SO-1/1', 'SO-1/2'])
        const unplaced = (rows as unknown[][]).filter((r) => r[0] === '')
        expect(unplaced).toHaveLength(1)
        expect(unplaced[0][4]).toBe('SO-2')
        expect(String(unplaced[0][11])).toContain('Not placed: Too heavy or too big')

        await click(button(/Download CSV/))
        expect(h.downloadCsvText).toHaveBeenCalledTimes(1)
        const [csv, csvName] = h.downloadCsvText.mock.calls[0]
        expect(csvName).toMatch(/\.csv$/)
        expect(csv).toContain('Load,Truck,Pickup,Drop,Order,Line')
        expect(csv).toContain('SO-2')
    })

    it('says so when the Excel file cannot be made', async () => {
        h.downloadSheet.mockRejectedValue(new Error('chunk failed'))
        await mountPage()
        await pickAndPropose()
        await click(button(/Download Excel/))
        expect(h.toastError).toHaveBeenCalledWith('Could not create the file. Try again.')
    })

    it('offers no download when no load could be made', async () => {
        await mountPage()
        await pickAndPropose(['o-2'], ['t-2'])
        expect(q('[data-testid="loadplan-no-loads"]')).not.toBeNull()
        expect(q('[data-testid="loadplan-export"]')).toBeNull()
    })

    describe('3D view of a proposed load', () => {
        const sized = (id: string, ln: number, qty: number, unit = 'carton') => ({
            ...line(id, 'o-1', ln, qty, 10, unit), length_m: 0.6, width_m: 0.4, height_m: 0.3,
        })
        // The 3D view is loaded lazily; under a busy test run the import can take more than one tick.
        const settleLazyView = async () => {
            for (let i = 0; i < 50 && !q('[data-testid="loadplan-3d-stub"], [data-testid="view3d-unavailable"]'); i++) {
                await act(async () => {
                    await new Promise((r) => setTimeout(r, 10))
                })
            }
        }
        const viewButton = (truckId: string) => q(`[data-testid="loadplan-3d-button-${truckId}"]`) as HTMLButtonElement
        const reason = (truckId: string) => q(`[data-testid="loadplan-3d-reason-${truckId}"]`)?.textContent

        it('is disabled with a reason when a line has no carton size', async () => {
            await mountPage()
            await pickAndPropose(['o-1'], ['t-1', 't-2'])
            const b = viewButton('t-2')
            expect(b.textContent).toContain('View in 3D')
            expect(b.disabled).toBe(true)
            expect(reason('t-2')).toContain('Some lines have no carton size')
            expect(b.getAttribute('aria-describedby')).toBe('loadplan-3d-t-2-reason')
            expect(b.className).toContain('min-h-[44px]')
        })

        it('is disabled with a reason when the truck body size is not recorded', async () => {
            h.listOrderLines.mockResolvedValue([sized('l-1', 1, 5), sized('l-2', 2, 30)])
            h.listTrucks.mockResolvedValue([truck('t-9', 'MH01-9', 500, { vehicle_type: 'own_build_body' })])
            await mountPage()
            await pickAndPropose(['o-1'], ['t-9'])
            expect(viewButton('t-9').disabled).toBe(true)
            expect(reason('t-9')).toContain('Truck body size not recorded')
        })

        it('is disabled with a reason when a line is counted by weight', async () => {
            h.listOrderLines.mockResolvedValue([sized('l-1', 1, 5), { ...sized('l-2', 2, 300, 'kg'), weight_per_unit_kg: null }])
            await mountPage()
            await pickAndPropose(['o-1'], ['t-1', 't-2'])
            const load = q('[data-testid^="loadplan-load-"]')!
            const truckId = load.getAttribute('data-testid')!.replace('loadplan-load-', '')
            expect(viewButton(truckId).disabled).toBe(true)
            expect(reason(truckId)).toContain('counted by weight')
        })

        it('opens the lazily loaded view with the body and units, says it is only a suggestion, and closes', async () => {
            h.listOrderLines.mockResolvedValue([sized('l-1', 1, 5), sized('l-2', 2, 30)])
            await mountPage()
            await pickAndPropose(['o-1'], ['t-1', 't-2'])
            const b = viewButton('t-2')
            expect(b.disabled).toBe(false)
            expect(reason('t-2')).toBeUndefined()
            expect(b.getAttribute('aria-expanded')).toBe('false')
            expect(q('[data-testid="loadplan-3d-stub"]')).toBeNull()

            await click(b)
            await settleLazyView()
            const region = q('[data-testid="loadplan-3d-t-2"]')!
            expect(region.getAttribute('role')).toBe('region')
            expect(region.getAttribute('aria-label')).toBe('Load 1 in 3D')
            expect(region.textContent).toContain('Suggested stacking only')
            expect(region.textContent).toContain('not a loading instruction')
            expect(region.textContent).toContain('axle load')
            // The packer now keeps both rules, so the page must not say it ignores weight on fragile cartons.
            expect(region.textContent).toContain('Nothing is stacked on fragile or non-stackable cartons')
            expect(region.textContent).toContain('most of its base')
            expect(region.textContent).not.toContain('weight resting on fragile cartons')
            expect(q('[data-testid="loadplan-3d-stub"]')!.textContent).toBe('3D view of Load 1')
            expect(b.getAttribute('aria-expanded')).toBe('true')
            expect(b.textContent).toContain('Hide 3D view')

            const props = h.viewProps.at(-1) as { bodyDimsM: number[]; lines: { label: string; units: number; unitDimsM: number[] }[] }
            // Tata 407 from the truck catalog: 4.0 x 1.8 x 1.8 m.
            expect(props.bodyDimsM).toEqual([4, 1.8, 1.8])
            expect(props.lines.map((l) => [l.label, l.units])).toEqual([
                ['Order SO-1 line 1', 5],
                ['Order SO-1 line 2', 30],
            ])
            expect(props.lines[0].unitDimsM).toEqual([0.6, 0.4, 0.3])

            await click(b)
            expect(q('[data-testid="loadplan-3d-t-2"]')).toBeNull()
            expect(b.textContent).toContain('View in 3D')
        })

        it('shows a plain message in place of the 3D view when it fails, and the rest of the page keeps working', async () => {
            h.listOrderLines.mockResolvedValue([sized('l-1', 1, 5), sized('l-2', 2, 30)])
            h.viewThrows = true
            await mountPage()
            await pickAndPropose(['o-1'], ['t-1', 't-2'])
            const b = viewButton('t-2')
            const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
            await click(b)
            await settleLazyView()
            spy.mockRestore()
            const region = q('[data-testid="loadplan-3d-t-2"]')!
            expect(region.querySelector('[data-testid="view3d-unavailable"]')!.textContent).toBe(
                "3D view isn't available on this device. The list above shows every box and its place.",
            )
            expect(region.textContent).toContain('Suggested stacking only')
            expect(q('[data-testid="loadplan-export"]')).not.toBeNull()
            await click(b)
            expect(q('[data-testid="loadplan-3d-t-2"]')).toBeNull()
            expect(b.textContent).toContain('View in 3D')
        })

        it('uses the truck\'s own body size and closes when a new plan is proposed', async () => {
            h.listOrderLines.mockResolvedValue([sized('l-1', 1, 5)])
            h.listTrucks.mockResolvedValue([truck('t-5', 'MH01-5', 500, { body_length_m: 6, body_width_m: 2, body_height_m: 2.2 })])
            await mountPage()
            await pickAndPropose(['o-1'], ['t-5'])
            await click(viewButton('t-5'))
            await settleLazyView()
            expect((h.viewProps.at(-1) as { bodyDimsM: number[] }).bodyDimsM).toEqual([6, 2, 2.2])
            await click(button(/Propose plan/))
            expect(q('[data-testid="loadplan-3d-t-5"]')).toBeNull()
            expect(viewButton('t-5').textContent).toContain('View in 3D')
        })
    })
})
