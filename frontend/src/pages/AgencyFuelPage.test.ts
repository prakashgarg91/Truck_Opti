import { act } from 'react'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// TO-150 fuel logs page: loading, denied, error with retry, empty, mileage from the pure lib,
// client-side validation (nothing sent when invalid), a successful save with one idempotency
// key, and a typed refusal shown next to the form.

const h = vi.hoisted(() => ({
    listTrucks: vi.fn(),
    listFuelLogs: vi.fn(),
    recordFuelLog: vi.fn(),
    toastError: vi.fn(),
    toastSuccess: vi.fn(),
}))

vi.mock('react-hot-toast', () => ({ default: { error: h.toastError, success: h.toastSuccess } }))
vi.mock('../utils/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('../services/agencyFleetCareApi', () => ({
    agencyFleetCareApi: {
        listTrucks: h.listTrucks,
        listFuelLogs: h.listFuelLogs,
        recordFuelLog: h.recordFuelLog,
    },
}))

import AgencyFuelPage from './AgencyFuelPage'
import { UserFacingError } from '../utils/userFacingError'

const TRUCKS = [
    { id: 't-1', rc_number: 'MH12AB1234', vehicle_type: 'Tipper' },
    { id: 't-2', rc_number: 'KA01CD5678', vehicle_type: 'Trailer' },
]
const LOGS = [
    { id: 'l-1', truck_id: 't-1', filled_on: '2026-11-01', litres: 40, price_per_litre: 100, total_amount: 4000, odometer_km: 1000, station: 'Pump A', payment_mode: 'card', receipt_ref: null, created_at: '2026-11-01T00:00:00Z' },
    { id: 'l-2', truck_id: 't-1', filled_on: '2026-11-05', litres: 40, price_per_litre: 110, total_amount: 4400, odometer_km: 1400, station: null, payment_mode: null, receipt_ref: null, created_at: '2026-11-05T00:00:00Z' },
    { id: 'l-3', truck_id: 't-1', filled_on: '2026-11-10', litres: 50, price_per_litre: 100, total_amount: 5000, odometer_km: 1800, station: 'Pump B', payment_mode: 'upi', receipt_ref: 'R-9', created_at: '2026-11-10T00:00:00Z' },
]

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root | null = null
let container: HTMLElement | null = null

async function mountPage(): Promise<HTMLElement> {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(createElement(AgencyFuelPage))
        await new Promise((r) => setTimeout(r, 0))
    })
    return container
}

beforeEach(() => {
    vi.clearAllMocks()
    h.listTrucks.mockResolvedValue(TRUCKS)
    h.listFuelLogs.mockResolvedValue(LOGS)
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

async function submitForm() {
    const form = q('form') as HTMLFormElement
    await act(async () => {
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
        await new Promise((r) => setTimeout(r, 0))
    })
}

describe('AgencyFuelPage', () => {
    it('shows a loading status before the lists arrive', async () => {
        h.listTrucks.mockReturnValue(new Promise(() => {}))
        h.listFuelLogs.mockReturnValue(new Promise(() => {}))
        await mountPage()
        expect(q('[data-testid="fuel-loading"]')).not.toBeNull()
        expect(q('[role="status"]')?.getAttribute('aria-busy')).toBe('true')
    })

    it('shows the denied panel when the caller has no agency access', async () => {
        h.listTrucks.mockRejectedValue(new UserFacingError('Agency approval is required.'))
        await mountPage()
        expect(q('[data-testid="fuel-denied"]')).not.toBeNull()
        expect(q('form')).toBeNull()
    })

    it('shows a retry banner on a load error and reloads on retry', async () => {
        h.listFuelLogs.mockRejectedValueOnce(new UserFacingError('Failed to load fuel logs'))
        await mountPage()
        const alert = q('[role="alert"]')
        expect(alert?.textContent).toContain('Could not load fuel logs')
        expect(text()).not.toContain('Permission denied')
        expect(q('[data-testid="fuel-denied"]')).toBeNull()
        h.listFuelLogs.mockResolvedValueOnce(LOGS)
        await click(button(/try again/i))
        expect(h.listFuelLogs).toHaveBeenCalledTimes(2)
        expect(q('[data-testid="fuel-empty"]')).toBeNull()
        expect(text()).toContain('MH12AB1234')
    })

    it('shows the empty states when no fuel has been logged', async () => {
        h.listFuelLogs.mockResolvedValue([])
        await mountPage()
        expect(q('[data-testid="fuel-empty"]')).not.toBeNull()
        expect(q('[data-testid="fuel-mileage-empty"]')).not.toBeNull()
    })

    it('shows km per litre for each truck, computed from the fills', async () => {
        await mountPage()
        // 800 km over 90 litres across the two plausible segments.
        expect(q('[data-testid="km-per-litre-t-1"]')?.textContent).toBe('8.89')
        expect(text()).toContain('Recent fills')
        expect(text()).toContain('Pump B')
    })

    it('blocks submit with field messages and sends nothing when the form is invalid', async () => {
        await mountPage()
        await submitForm()
        expect(text()).toContain('Choose a truck.')
        expect(text()).toContain('Enter litres between 1 and 1,000.')
        expect(h.recordFuelLog).not.toHaveBeenCalled()
        expect(q('#fuel-litres')?.getAttribute('aria-invalid')).toBe('true')
    })

    it('saves a valid fill with one idempotency key, then refetches and resets the form', async () => {
        h.recordFuelLog.mockResolvedValue({ ok: true, logId: 'l-9', replay: false })
        await mountPage()
        await setValue(q('#fuel-truckId'), 't-2')
        await setValue(q('#fuel-filledOn'), '2026-11-20')
        await setValue(q('#fuel-litres'), '30')
        await setValue(q('#fuel-pricePerLitre'), '101.5')
        await setValue(q('#fuel-totalAmount'), '3045')
        await setValue(q('#fuel-odometerKm'), '2,500')
        await setValue(q('#fuel-paymentMode'), 'upi')
        await submitForm()
        expect(h.recordFuelLog).toHaveBeenCalledTimes(1)
        const [input] = h.recordFuelLog.mock.calls[0]
        expect(input).toMatchObject({
            truckId: 't-2',
            filledOn: '2026-11-20',
            litres: 30,
            pricePerLitre: 101.5,
            totalAmount: 3045,
            odometerKm: 2500,
            station: null,
            paymentMode: 'upi',
            receiptRef: null,
        })
        expect(typeof input.idempotencyKey).toBe('string')
        expect(h.toastSuccess).toHaveBeenCalledWith('Fuel log saved.')
        expect(h.listFuelLogs).toHaveBeenCalledTimes(2)
        expect((q('#fuel-litres') as HTMLInputElement).value).toBe('')
    })

    it('shows a typed refusal next to the form and keeps the entered values', async () => {
        h.recordFuelLog.mockResolvedValue({ ok: false, error: 'odometer_not_increasing', message: 'The odometer must be higher than the last fill (1,800 km).' })
        await mountPage()
        await setValue(q('#fuel-truckId'), 't-1')
        await setValue(q('#fuel-filledOn'), '2026-11-20')
        await setValue(q('#fuel-litres'), '30')
        await setValue(q('#fuel-pricePerLitre'), '100')
        await setValue(q('#fuel-totalAmount'), '3000')
        await setValue(q('#fuel-odometerKm'), '1500')
        await submitForm()
        expect(q('form [role="alert"]')?.textContent).toContain('1,800 km')
        expect((q('#fuel-odometerKm') as HTMLInputElement).value).toBe('1500')
        expect(h.toastError).toHaveBeenCalled()
    })
})

describe('AgencyFuelPage truck retention and fills table', () => {
    it('keeps the selected truck after a successful save and resets the other fields', async () => {
        h.recordFuelLog.mockResolvedValue({ ok: true, logId: 'l-10', replay: false })
        await mountPage()
        await setValue(q('#fuel-truckId'), 't-2')
        await setValue(q('#fuel-filledOn'), '2026-11-20')
        await setValue(q('#fuel-litres'), '30')
        await setValue(q('#fuel-pricePerLitre'), '101.5')
        await setValue(q('#fuel-totalAmount'), '3045')
        await setValue(q('#fuel-odometerKm'), '2,500')
        await submitForm()
        expect(h.recordFuelLog).toHaveBeenCalledTimes(1)
        expect((q('#fuel-truckId') as HTMLSelectElement).value).toBe('t-2')
        expect((q('#fuel-litres') as HTMLInputElement).value).toBe('')
        expect((q('#fuel-odometerKm') as HTMLInputElement).value).toBe('')
        // #132: the date goes back to today, not blank, after a save.
        expect((q('#fuel-filledOn') as HTMLInputElement).value).toBe(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }))
        expect((q('#fuel-totalAmount') as HTMLInputElement).value).toBe('')
    })

    it('the recent fills table sits in a keyboard-reachable scroll region with the Total column on one line', async () => {
        await mountPage()
        const table = Array.from((container as HTMLElement).querySelectorAll('table')).find((t) =>
            (t.querySelector('caption')?.textContent ?? '') === 'Fuel fills, most recent first',
        ) as HTMLTableElement
        expect(table).toBeTruthy()
        const region = table.parentElement as HTMLElement
        expect(region.getAttribute('role')).toBe('region')
        expect(region.tabIndex).toBe(0)
        expect(region.classList.contains('overflow-x-auto')).toBe(true)
        expect(region.classList.contains('max-w-full')).toBe(true)
        expect(table.classList.contains('whitespace-nowrap')).toBe(true)
    })
})

// Launch a11y audit items 3 and 6: scroll regions are keyboard reachable and named, and
// no two landmarks on the page share an accessible name.
describe('AgencyFuelPage landmarks (a11y audit items 3 and 6)', () => {
    it('makes the mileage scroll region keyboard reachable and named', async () => {
        await mountPage()
        const region = q('[aria-label="Mileage by truck table"]') as HTMLElement | null
        expect(region).not.toBeNull()
        expect(region!.getAttribute('role')).toBe('region')
        expect(region!.getAttribute('tabindex')).toBe('0')
    })

    it('gives the recent fills region its own name and keeps every landmark name unique', async () => {
        await mountPage()
        const region = q('[aria-label="Recent fills table"]') as HTMLElement | null
        expect(region).not.toBeNull()
        expect(region!.getAttribute('role')).toBe('region')
        expect(q('[role="region"][aria-labelledby="fuel-history-heading"]')).toBeNull()
        const names = Array.from((container as HTMLElement).querySelectorAll('section[aria-labelledby], [role="region"]')).map((el) => {
            const labelledBy = el.getAttribute('aria-labelledby')
            return el.getAttribute('aria-label') || (labelledBy ? (container as HTMLElement).querySelector(`#${labelledBy}`)?.textContent || '' : '')
        })
        expect(names.length).toBeGreaterThan(1)
        expect(new Set(names).size).toBe(names.length)
    })
})

describe('AgencyFuelPage quick entry (#132)', () => {
    const todayIst = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })

    it('starts the date at today', async () => {
        await mountPage()
        expect((q('#fuel-filledOn') as HTMLInputElement).value).toBe(todayIst())
    })

    it('fills the total from litres x price, rounded to paise, and follows changes', async () => {
        await mountPage()
        await setValue(q('#fuel-litres'), '33.5')
        expect((q('#fuel-totalAmount') as HTMLInputElement).value).toBe('')
        await setValue(q('#fuel-pricePerLitre'), '94.27')
        expect((q('#fuel-totalAmount') as HTMLInputElement).value).toBe('3158.05')
        await setValue(q('#fuel-litres'), '40')
        expect((q('#fuel-totalAmount') as HTMLInputElement).value).toBe('3770.80')
    })

    it('keeps a total typed by hand, and follows the rate again once it is cleared', async () => {
        await mountPage()
        await setValue(q('#fuel-litres'), '30')
        await setValue(q('#fuel-pricePerLitre'), '100')
        await setValue(q('#fuel-totalAmount'), '2990')
        await setValue(q('#fuel-litres'), '31')
        expect((q('#fuel-totalAmount') as HTMLInputElement).value).toBe('2990')
        await setValue(q('#fuel-totalAmount'), '')
        await setValue(q('#fuel-litres'), '32')
        expect((q('#fuel-totalAmount') as HTMLInputElement).value).toBe('3200.00')
    })

    it('saves the auto-filled total without the total being typed', async () => {
        h.recordFuelLog.mockResolvedValue({ ok: true, logId: 'l-11', replay: false })
        await mountPage()
        await setValue(q('#fuel-truckId'), 't-1')
        await setValue(q('#fuel-litres'), '30')
        await setValue(q('#fuel-pricePerLitre'), '101.5')
        await setValue(q('#fuel-odometerKm'), '2,500')
        await submitForm()
        expect(h.recordFuelLog).toHaveBeenCalledTimes(1)
        expect(h.recordFuelLog.mock.calls[0][0]).toMatchObject({ filledOn: todayIst(), totalAmount: 3045 })
    })

    it('points the total box at its hint', async () => {
        await mountPage()
        expect(q('#fuel-totalAmount')?.getAttribute('aria-describedby')).toBe('fuel-totalAmount-hint')
        expect(q('#fuel-totalAmount-hint')?.textContent).toContain('litres × price')
    })
})

describe('AgencyFuelPage phone layout (#133)', () => {
    it('shows card lists below md and keeps the tables from md up', async () => {
        await mountPage()
        const fills = q('[data-testid="fuel-fill-cards"]') as HTMLElement
        expect(fills.className).toContain('md:hidden')
        expect(fills.querySelectorAll('li')).toHaveLength(LOGS.length)
        expect(fills.textContent).toContain('MH12AB1234')
        expect(fills.textContent).toContain('Pump B')
        const mileage = q('[data-testid="fuel-mileage-cards"]') as HTMLElement
        expect(mileage.className).toContain('md:hidden')
        expect(mileage.textContent).toContain('Km per litre')
        for (const label of ['Recent fills table', 'Mileage by truck table']) {
            const region = q(`[role="region"][aria-label="${label}"]`) as HTMLElement
            expect(region.parentElement?.className).toBe('hidden md:block')
        }
    })
})
