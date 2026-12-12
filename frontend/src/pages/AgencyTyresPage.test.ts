import { act } from 'react'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// TO-150 tyres page: loading, denied, empty, life in km from the event history, the add form
// validation, a stock tyre retired through an explicit confirm step, and the event choices that
// follow the tyre's status.

const h = vi.hoisted(() => ({
    listTrucks: vi.fn(),
    listTyres: vi.fn(),
    listTyreEvents: vi.fn(),
    addTyre: vi.fn(),
    recordTyreEvent: vi.fn(),
    retireTyre: vi.fn(),
    toastError: vi.fn(),
    toastSuccess: vi.fn(),
}))

vi.mock('react-hot-toast', () => ({ default: { error: h.toastError, success: h.toastSuccess } }))
vi.mock('../utils/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('../services/agencyFleetCareApi', () => ({
    agencyFleetCareApi: {
        listTrucks: h.listTrucks,
        listTyres: h.listTyres,
        listTyreEvents: h.listTyreEvents,
        addTyre: h.addTyre,
        recordTyreEvent: h.recordTyreEvent,
        retireTyre: h.retireTyre,
    },
}))

import AgencyTyresPage from './AgencyTyresPage'
import { UserFacingError } from '../utils/userFacingError'

const TRUCKS = [{ id: 't-1', rc_number: 'MH12AB1234', vehicle_type: 'Tipper' }]
const TYRES = [
    { id: 'ty-fit', serial_no: 'SN-FIT', brand: 'MRF', size: '295/80R22.5', purchase_date: '2026-01-01', cost: 12000, status: 'fitted', truck_id: 't-1', position: 'FL', version: 3, created_at: '2026-01-01T00:00:00Z' },
    { id: 'ty-stock', serial_no: 'SN-STOCK', brand: 'Apollo', size: '10R20', purchase_date: '2026-02-01', cost: 9000, status: 'stock', truck_id: null, position: null, version: 2, created_at: '2026-02-01T00:00:00Z' },
]
const EVENTS = [
    { id: 'e-1', tyre_id: 'ty-fit', truck_id: 't-1', event: 'fit', position: 'FL', odometer_km: 1000, event_on: '2026-01-02', notes: null, created_at: '2026-01-02T00:00:00Z' },
    { id: 'e-2', tyre_id: 'ty-fit', truck_id: 't-1', event: 'rotate', position: 'RL', odometer_km: 1500, event_on: '2026-03-02', notes: null, created_at: '2026-03-02T00:00:00Z' },
]

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root | null = null
let container: HTMLElement | null = null

async function mountPage(): Promise<HTMLElement> {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(createElement(AgencyTyresPage))
        await new Promise((r) => setTimeout(r, 0))
    })
    return container
}

beforeEach(() => {
    vi.clearAllMocks()
    h.listTrucks.mockResolvedValue(TRUCKS)
    h.listTyres.mockResolvedValue(TYRES)
    h.listTyreEvents.mockResolvedValue(EVENTS)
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

async function setValue(el: Element | null, value: string) {
    const input = el as HTMLInputElement | HTMLSelectElement
    const proto = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
    await act(async () => {
        Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(input, value)
        input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
        await new Promise((r) => setTimeout(r, 0))
    })
}

async function click(b: Element | null | undefined) {
    await act(async () => {
        b!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        await new Promise((r) => setTimeout(r, 0))
    })
}

async function submitForm(index: number) {
    const form = Array.from((container as HTMLElement).querySelectorAll('form'))[index] as HTMLFormElement
    await act(async () => {
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
        await new Promise((r) => setTimeout(r, 0))
    })
}

describe('AgencyTyresPage', () => {
    it('shows the denied panel when the caller has no agency access', async () => {
        h.listTyres.mockRejectedValue(new UserFacingError('Agency approval is required.'))
        await mountPage()
        expect(q('[data-testid="tyres-denied"]')).not.toBeNull()
    })

    it('shows the empty state when no tyre is recorded', async () => {
        h.listTyres.mockResolvedValue([])
        h.listTyreEvents.mockResolvedValue([])
        await mountPage()
        expect(q('[data-testid="tyres-empty"]')).not.toBeNull()
        expect(text()).toContain('Add the first tyre below.')
    })

    it('reports life in km from the fit and the latest odometer while fitted', async () => {
        await mountPage()
        expect(q('[data-testid="tyre-life-ty-fit"]')?.textContent).toBe('500')
        expect(q('[data-testid="tyre-life-ty-stock"]')?.textContent).toBe('0')
        expect(text()).toContain('MH12AB1234 · Front left (FL)')
    })

    it('blocks an empty add form with field messages and sends nothing', async () => {
        await mountPage()
        await submitForm(1)
        expect(text()).toContain('Enter the tyre serial number.')
        expect(h.addTyre).not.toHaveBeenCalled()
    })

    it('adds a tyre with one key and refetches on success', async () => {
        h.addTyre.mockResolvedValue({ ok: true, tyreId: 'ty-new', replay: false })
        await mountPage()
        await setValue(q('#tyre-serialNo'), 'SN-NEW')
        await setValue(q('#tyre-brand'), 'JK')
        await setValue(q('#tyre-size'), '10R20')
        await setValue(q('#tyre-purchaseDate'), '2026-11-01')
        await setValue(q('#tyre-cost'), '8,750')
        await submitForm(1)
        expect(h.addTyre).toHaveBeenCalledTimes(1)
        expect(h.addTyre.mock.calls[0][0]).toMatchObject({ serialNo: 'SN-NEW', brand: 'JK', size: '10R20', purchaseDate: '2026-11-01', cost: 8750 })
        expect(typeof h.addTyre.mock.calls[0][0].idempotencyKey).toBe('string')
        expect(h.toastSuccess).toHaveBeenCalledWith('Tyre added to stock.')
        expect(h.listTyres).toHaveBeenCalledTimes(2)
    })

    it('retires a stock tyre only after an explicit confirm, with its version', async () => {
        h.retireTyre.mockResolvedValue({ ok: true, replay: false, version: 3 })
        await mountPage()
        await click(q('button[aria-label="Retire tyre SN-STOCK"]'))
        expect(h.retireTyre).not.toHaveBeenCalled()
        await click(button(/confirm retire/i))
        expect(h.retireTyre).toHaveBeenCalledWith({ tyreId: 'ty-stock', expectedVersion: 2 })
        expect(h.toastSuccess).toHaveBeenCalledWith('Tyre retired.')
    })

    it('offers only the events that fit the tyre status', async () => {
        await mountPage()
        const event = q('#tyre-event-event') as HTMLSelectElement
        expect(event.disabled).toBe(true)
        await setValue(q('#tyre-event-tyre'), 'ty-fit')
        const fittedOptions = Array.from((q('#tyre-event-event') as HTMLSelectElement).options).map((o) => o.value)
        expect(fittedOptions).toEqual(['', 'rotate', 'remove', 'puncture'])
        await setValue(q('#tyre-event-tyre'), 'ty-stock')
        const stockOptions = Array.from((q('#tyre-event-event') as HTMLSelectElement).options).map((o) => o.value)
        expect(stockOptions).toEqual(['', 'fit', 'retread'])
    })

    it('shows a typed refusal for an event and keeps the form', async () => {
        h.recordTyreEvent.mockResolvedValue({ ok: false, error: 'tyre_not_on_truck', message: 'This tyre is not fitted on that truck.' })
        await mountPage()
        await setValue(q('#tyre-event-tyre'), 'ty-fit')
        await setValue(q('#tyre-event-event'), 'puncture')
        await setValue(q('#tyre-event-odometerKm'), '1600')
        await setValue(q('#tyre-event-eventOn'), '2026-11-02')
        await submitForm(0)
        expect(h.recordTyreEvent).toHaveBeenCalledWith(expect.objectContaining({ tyreId: 'ty-fit', event: 'puncture', truckId: 't-1', odometerKm: 1600 }))
        expect(q('form [role="alert"]')?.textContent).toContain('not fitted on that truck')
        expect((q('#tyre-event-odometerKm') as HTMLInputElement).value).toBe('1600')
    })
})

describe('AgencyTyresPage load failure and table region', () => {
    it('a failed load shows Could not load with Try again, never the permission panel, and retries', async () => {
        h.listTyres.mockRejectedValueOnce(new Error('network down'))
        await mountPage()
        expect(text()).toContain('Could not load tyres')
        expect(text()).not.toContain('Permission denied')
        expect(q('[data-testid="tyres-denied"]')).toBeNull()
        const retry = button(/try again/i)
        expect(retry).toBeDefined()
        await click(retry)
        expect(h.listTyres).toHaveBeenCalledTimes(2)
        expect(text()).not.toContain('Could not load tyres')
    })

    it('the tyre table sits in a width-bounded, keyboard-reachable scroll region so the page does not scroll sideways', async () => {
        await mountPage()
        const table = q('table') as HTMLTableElement
        expect(table).not.toBeNull()
        const region = table.parentElement as HTMLElement
        expect(region.getAttribute('role')).toBe('region')
        expect(region.tabIndex).toBe(0)
        expect(region.classList.contains('overflow-x-auto')).toBe(true)
        expect(region.classList.contains('max-w-full')).toBe(true)
        // The sr-only "Actions" header is position:absolute. Without a positioned scroll container it escapes
        // the overflow clip and widens the whole page (measured 446px on a 390px phone).
        expect(region.classList.contains('relative')).toBe(true)
    })
})

// Launch a11y audit items 3 and 6 (tyres list): keyboard reachable, uniquely named region.
describe('AgencyTyresPage landmarks (a11y audit items 3 and 6)', () => {
    it('names the tyre list scroll region uniquely and makes it keyboard reachable', async () => {
        await mountPage()
        const region = q('[aria-label="All tyres table"]') as HTMLElement | null
        expect(region).not.toBeNull()
        expect(region!.getAttribute('role')).toBe('region')
        expect(region!.getAttribute('tabindex')).toBe('0')
        expect(q('[role="region"][aria-labelledby="tyre-list-heading"]')).toBeNull()
    })
})

// Issue #134: the position is picked on a truck diagram, not typed.
describe('AgencyTyresPage tyre position picker (#134)', () => {
    it('fits a stock tyre at a picked position, with the taken position greyed out', async () => {
        h.recordTyreEvent.mockResolvedValue({ ok: true, replay: false })
        await mountPage()
        expect(q('[data-testid="tyre-position-picker"]')).toBeNull()
        await setValue(q('#tyre-event-tyre'), 'ty-stock')
        await setValue(q('#tyre-event-event'), 'fit')
        await setValue(q('#tyre-event-truckId'), 't-1')
        const taken = q('button[data-code="FL"]') as HTMLButtonElement
        expect(taken.disabled).toBe(true)
        expect(taken.getAttribute('aria-label')).toContain('has tyre SN-FIT')
        await click(q('button[data-code="R1LO"]'))
        expect(q('button[data-code="R1LO"]')?.getAttribute('aria-checked')).toBe('true')
        expect(q('[data-testid="tyre-position-selected"]')?.textContent).toBe('Selected: Rear axle 1, left outer')
        await setValue(q('#tyre-event-odometerKm'), '2000')
        await setValue(q('#tyre-event-eventOn'), '2026-11-02')
        await submitForm(0)
        expect(h.recordTyreEvent).toHaveBeenCalledWith(expect.objectContaining({ tyreId: 'ty-stock', event: 'fit', truckId: 't-1', position: 'R1LO' }))
    })

    it('asks for a position before a fit is saved and moves focus to the diagram', async () => {
        await mountPage()
        await setValue(q('#tyre-event-tyre'), 'ty-stock')
        await setValue(q('#tyre-event-event'), 'fit')
        await setValue(q('#tyre-event-truckId'), 't-1')
        await setValue(q('#tyre-event-odometerKm'), '2000')
        await setValue(q('#tyre-event-eventOn'), '2026-11-02')
        await submitForm(0)
        expect(h.recordTyreEvent).not.toHaveBeenCalled()
        expect(text()).toContain('Choose the tyre position.')
        const group = q('#tyre-event-position') as HTMLElement
        expect(group.getAttribute('role')).toBe('radiogroup')
        expect(group.getAttribute('aria-invalid')).toBe('true')
        expect(document.activeElement).toBe(group)
    })

    it('hides the position for events that do not use one', async () => {
        await mountPage()
        await setValue(q('#tyre-event-tyre'), 'ty-fit')
        await setValue(q('#tyre-event-event'), 'remove')
        expect(q('[data-testid="tyre-position-picker"]')).toBeNull()
        await setValue(q('#tyre-event-event'), 'rotate')
        expect(q('[data-testid="tyre-position-picker"]')).not.toBeNull()
    })

    it('opens an older typed position in the text box so it is kept', async () => {
        h.listTyres.mockResolvedValue([{ ...TYRES[0], position: 'RR2' }, TYRES[1]])
        await mountPage()
        expect(text()).toContain('MH12AB1234 · RR2')
        await setValue(q('#tyre-event-tyre'), 'ty-fit')
        await setValue(q('#tyre-event-event'), 'rotate')
        const box = q('#tyre-event-position') as HTMLInputElement
        expect(box.tagName).toBe('INPUT')
        expect(box.value).toBe('RR2')
        expect(box.maxLength).toBe(20)
    })
})

describe('AgencyTyresPage phone layout (#133)', () => {
    it('shows one card per tyre below md and keeps the table from md up', async () => {
        await mountPage()
        const cards = q('[data-testid="tyre-cards"]') as HTMLElement
        expect(cards.className).toContain('md:hidden')
        expect(cards.querySelectorAll('li')).toHaveLength(TYRES.length)
        expect(cards.textContent).toContain('SN-STOCK')
        const region = q('[role="region"][aria-label="All tyres table"]') as HTMLElement
        expect(region.parentElement?.className).toBe('hidden md:block')
    })

    it('retires a stock tyre from its card with the same confirm step', async () => {
        h.retireTyre.mockResolvedValue({ ok: true, replay: false, version: 3 })
        await mountPage()
        const cards = q('[data-testid="tyre-cards"]') as HTMLElement
        await click(cards.querySelector('button[aria-label="Retire tyre SN-STOCK"]'))
        expect(h.retireTyre).not.toHaveBeenCalled()
        const confirm = Array.from(cards.querySelectorAll('button')).find((b) => /confirm retire/i.test(b.textContent || ''))
        await click(confirm)
        expect(h.retireTyre).toHaveBeenCalledWith({ tyreId: 'ty-stock', expectedVersion: 2 })
    })
})
