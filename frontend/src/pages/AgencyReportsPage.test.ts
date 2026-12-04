import { act } from 'react'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Reports page: loading, error with retry, empty states (refusals: AgencyReportsPage.denial.test.ts) with disabled CSV buttons on
// every tab, period validation (from must not be after to), tab switching by click and with the
// arrow keys, and a CSV download through the accounting export's blob mechanism.

const h = vi.hoisted(() => ({
    listTrucks: vi.fn(),
    listFuelLogs: vi.fn(),
    listTyres: vi.fn(),
    listTyreEvents: vi.fn(),
    listExpenses: vi.fn(),
    listInvoices: vi.fn(),
    listClients: vi.fn(),
    toastError: vi.fn(),
    toastSuccess: vi.fn(),
}))

vi.mock('react-hot-toast', () => ({ default: { error: h.toastError, success: h.toastSuccess } }))
vi.mock('../utils/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('../services/agencyFleetCareApi', () => ({
    agencyFleetCareApi: {
        listTrucks: h.listTrucks,
        listFuelLogs: h.listFuelLogs,
        listTyres: h.listTyres,
        listTyreEvents: h.listTyreEvents,
    },
}))
// The expense-summary report lib also imports EXPENSE_CATEGORIES from this module, so the mock
// has to keep it: the canonical category list drives the report's fixed rows.
vi.mock('../services/agencyInvoicesApi', () => ({
    agencyInvoicesApi: {
        listInvoices: h.listInvoices,
        listClients: h.listClients,
    },
}))
vi.mock('../services/agencyExpensesApi', () => ({
    EXPENSE_CATEGORIES: ['fuel', 'toll', 'maintenance', 'driver_allowance', 'insurance', 'permit', 'other'],
    agencyExpensesApi: {
        listExpenses: h.listExpenses,
    },
}))

import AgencyReportsPage from './AgencyReportsPage'
import { UserFacingError } from '../utils/userFacingError'

const TRUCKS = [
    { id: 't-1', rc_number: 'MH12AB1234', vehicle_type: 'Tipper' },
    { id: 't-2', rc_number: 'KA01CD5678', vehicle_type: 'Trailer' },
]
const FUEL_LOGS = [
    { id: 'l-1', truck_id: 't-1', filled_on: '2026-11-01', litres: 40, price_per_litre: 100, total_amount: 4000, odometer_km: 1000, station: 'Pump A', payment_mode: 'card', receipt_ref: null, created_at: '2026-11-01T00:00:00Z' },
    { id: 'l-2', truck_id: 't-1', filled_on: '2026-11-05', litres: 40, price_per_litre: 110, total_amount: 4400, odometer_km: 1400, station: null, payment_mode: null, receipt_ref: null, created_at: '2026-11-05T00:00:00Z' },
    { id: 'l-3', truck_id: 't-1', filled_on: '2026-11-10', litres: 50, price_per_litre: 100, total_amount: 5000, odometer_km: 1800, station: 'Pump B', payment_mode: 'upi', receipt_ref: 'R-9', created_at: '2026-11-10T00:00:00Z' },
    { id: 'l-4', truck_id: 't-2', filled_on: '2026-11-02', litres: 30, price_per_litre: 95, total_amount: 2850, odometer_km: 5000, station: null, payment_mode: null, receipt_ref: null, created_at: '2026-11-02T00:00:00Z' },
]
const TYRES = [
    { id: 'ty-1', serial_no: 'TY-001', brand: 'MRF', size: '11R20', purchase_date: '2026-11-01', cost: 45000, status: 'fitted', truck_id: 't-1', position: 'FL', version: 1, created_at: '2026-11-01T00:00:00Z' },
]
const TYRE_EVENTS = [
    { id: 'ev-1', tyre_id: 'ty-1', truck_id: 't-1', event: 'fit', position: 'FL', odometer_km: 1000, event_on: '2026-11-01', notes: null, created_at: '2026-11-01T00:00:00Z' },
]
const EXPENSES = [
    { id: 'x-1', truck_id: 't-1', category: 'toll', amount_paise: 250000, spent_on: '2026-11-03', note: null, created_at: '2026-11-03T00:00:00Z' },
]

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root | null = null
let container: HTMLElement | null = null

async function mountPage(): Promise<HTMLElement> {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(createElement(AgencyReportsPage))
        await new Promise((r) => setTimeout(r, 0))
    })
    return container
}

beforeEach(() => {
    vi.clearAllMocks()
    h.listTrucks.mockResolvedValue(TRUCKS)
    h.listFuelLogs.mockResolvedValue(FUEL_LOGS)
    h.listTyres.mockResolvedValue(TYRES)
    h.listTyreEvents.mockResolvedValue(TYRE_EVENTS)
    h.listExpenses.mockResolvedValue(EXPENSES)
    h.listInvoices.mockResolvedValue([])
    h.listClients.mockResolvedValue([])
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
const clickTab = (label: RegExp) =>
    click(Array.from((container as HTMLElement).querySelectorAll('[role="tab"]')).find((t) => label.test(t.textContent || '')))

async function setValue(el: Element | null, value: string) {
    const input = el as HTMLInputElement
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
        input.dispatchEvent(new Event('input', { bubbles: true }))
        await new Promise((r) => setTimeout(r, 0))
    })
}

async function click(b: Element | null | undefined) {
    await act(async () => {
        b!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        await new Promise((r) => setTimeout(r, 0))
    })
}

/** Applies a fixed period so range-dependent tables are deterministic whatever day the test runs. */
async function applyPeriod(from: string, to: string) {
    await setValue(q('#reports-from'), from)
    await setValue(q('#reports-to'), to)
    await click(button(/apply period/i))
}

// jsdom's Blob may have no .text(); FileReader is always available there
function blobText(blob: Blob): Promise<string> {
    if (typeof (blob as unknown as { text?: unknown }).text === 'function') {
        return blob.text()
    }
    return new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(reader.error)
        reader.readAsText(blob)
    })
}

// jsdom has no URL.createObjectURL and anchor click would try to navigate;
// stub both so the download path can be asserted end to end.
function stubDownload() {
    const blobs: Blob[] = []
    const revoked: string[] = []
    const urlAny = URL as unknown as Record<string, unknown>
    const origCreate = urlAny.createObjectURL
    const origRevoke = urlAny.revokeObjectURL
    urlAny.createObjectURL = (b: Blob) => {
        blobs.push(b)
        return 'blob:mock-reports'
    }
    urlAny.revokeObjectURL = (u: string) => {
        revoked.push(u)
    }
    const anchors: HTMLAnchorElement[] = []
    const spy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
        anchors.push(this)
    })
    const restore = () => {
        spy.mockRestore()
        if (origCreate === undefined) delete urlAny.createObjectURL
        else urlAny.createObjectURL = origCreate
        if (origRevoke === undefined) delete urlAny.revokeObjectURL
        else urlAny.revokeObjectURL = origRevoke
    }
    return { blobs, revoked, getAnchor: () => anchors[anchors.length - 1] ?? null, restore }
}

describe('AgencyReportsPage', () => {
    it('shows a loading status before the lists arrive', async () => {
        h.listTrucks.mockReturnValue(new Promise(() => {}))
        h.listFuelLogs.mockReturnValue(new Promise(() => {}))
        await mountPage()
        expect(q('[data-testid="reports-loading"]')).not.toBeNull()
        expect(q('[role="status"]')?.getAttribute('aria-busy')).toBe('true')
    })

    it('shows a retry banner on a load error and reloads on retry', async () => {
        h.listTyreEvents.mockRejectedValueOnce(new UserFacingError('Could not load tyre events'))
        await mountPage()
        const alert = q('[role="alert"]')
        expect(alert?.textContent).toContain('Could not load reports')
        expect(q('[data-testid="reports-denied"]')).toBeNull()
        await click(button(/try again/i))
        expect(h.listTyreEvents).toHaveBeenCalledTimes(2)
        expect(q('[data-testid="reports-truck-cost-empty"]')).toBeNull()
        expect(text()).toContain('MH12AB1234')
    })

    it('shows the empty state and a disabled CSV button on every tab when there is no data', async () => {
        h.listTrucks.mockResolvedValue([])
        h.listFuelLogs.mockResolvedValue([])
        h.listTyres.mockResolvedValue([])
        h.listTyreEvents.mockResolvedValue([])
        h.listExpenses.mockResolvedValue([])
        await mountPage()
        expect(q('[data-testid="reports-truck-cost-empty"]')).not.toBeNull()
        expect((q('[data-testid="reports-csv-truckCost"]') as HTMLButtonElement).disabled).toBe(true)
        await clickTab(/Fuel efficiency/)
        expect(q('[data-testid="reports-fuel-empty"]')).not.toBeNull()
        expect((q('[data-testid="reports-csv-fuel"]') as HTMLButtonElement).disabled).toBe(true)
        await clickTab(/Tyres/)
        expect(q('[data-testid="reports-tyres-empty"]')).not.toBeNull()
        expect((q('[data-testid="reports-csv-tyres"]') as HTMLButtonElement).disabled).toBe(true)
        await clickTab(/Expense summary/)
        expect(q('[data-testid="reports-expense-summary-empty"]')).not.toBeNull()
        expect((q('[data-testid="reports-csv-expenseSummary"]') as HTMLButtonElement).disabled).toBe(true)
    })

    it('switches tabs by click and with the arrow keys, showing each report', async () => {
        await mountPage()
        await applyPeriod('2026-10-01', '2026-11-30')
        expect(h.listExpenses).toHaveBeenLastCalledWith('2026-10-01', '2026-11-30')
        expect(q('#panel-truckCost')).not.toBeNull()
        expect(q('[data-testid="reports-csv-truckCost"]')).not.toBeNull()
        expect((q('[data-testid="reports-csv-truckCost"]') as HTMLButtonElement).disabled).toBe(false)
        expect(text()).toContain('MH12AB1234')

        await clickTab(/Fuel efficiency/)
        expect(q('#panel-fuel')).not.toBeNull()
        expect(q('#panel-truckCost')).toBeNull()
        // 800 km over 90 litres across the two plausible segments.
        expect(q('[data-testid="km-per-litre-t-1"]')?.textContent).toBe('8.89')
        expect(text()).toContain('Not enough data')

        const fuelTab = q('#tab-fuel') as HTMLButtonElement
        await act(async () => {
            fuelTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
            await new Promise((r) => setTimeout(r, 0))
        })
        expect(q('#tab-truckCost')?.getAttribute('aria-selected')).toBe('true')
        expect(q('#panel-truckCost')).not.toBeNull()
        expect(q('#panel-fuel')).toBeNull()

        await clickTab(/Tyres/)
        expect(q('#panel-tyres')).not.toBeNull()
        expect(text()).toContain('TY-001')
        expect(text()).toContain('Brand summary')
    })

    it('rejects a period whose start is after its end and fetches nothing new', async () => {
        await mountPage()
        await applyPeriod('2026-11-30', '2026-10-01')
        expect(q('[role="alert"]')?.textContent).toContain('The start date must be on or before the end date.')
        expect(h.listExpenses).toHaveBeenCalledTimes(1)
    })

    it('asks the fuel list only for the selected period', async () => {
        await mountPage()
        await applyPeriod('2026-10-01', '2026-11-30')
        expect(h.listFuelLogs).toHaveBeenLastCalledWith({ from: '2026-10-01', to: '2026-11-30' })
    })

    it('keeps the last loaded period and disables every CSV when a wider period fails to load', async () => {
        await mountPage()
        await applyPeriod('2026-10-01', '2026-11-30')
        expect((q('[data-testid="reports-csv-truckCost"]') as HTMLButtonElement).disabled).toBe(false)

        // Extend the period; the expenses request for the wider range fails.
        h.listExpenses.mockRejectedValueOnce(new UserFacingError('Failed to load expenses'))
        await applyPeriod('2026-06-01', '2026-11-30')
        expect(q('[role="alert"]')?.textContent).toContain('Could not load reports')
        expect((q('[data-testid="reports-csv-truckCost"]') as HTMLButtonElement).disabled).toBe(true)
        await clickTab(/Fuel efficiency/)
        expect((q('[data-testid="reports-csv-fuel"]') as HTMLButtonElement).disabled).toBe(true)
        await clickTab(/Expense summary/)
        expect((q('[data-testid="reports-csv-expenseSummary"]') as HTMLButtonElement).disabled).toBe(true)
        await clickTab(/Truck cost/)
        expect((q('[data-testid="reports-csv-truckCost"]') as HTMLButtonElement).disabled).toBe(true)
        // The shown tables still describe the period they were loaded for, not the one that failed.
        expect(text()).toContain('2026-10-01 to 2026-11-30')
        expect(text()).not.toContain('2026-06-01 to 2026-11-30')
    })

    it('exports the newly selected period only after the retry loads every list', async () => {
        await mountPage()
        await applyPeriod('2026-10-01', '2026-11-30')
        h.listExpenses.mockRejectedValueOnce(new UserFacingError('Failed to load expenses'))
        await applyPeriod('2026-06-01', '2026-11-30')
        expect(q('[role="alert"]')?.textContent).toContain('Could not load reports')

        await click(button(/try again/i))
        expect(q('[role="alert"]')).toBeNull()
        expect((q('[data-testid="reports-csv-truckCost"]') as HTMLButtonElement).disabled).toBe(false)
        const stub = stubDownload()
        try {
            await click(q('[data-testid="reports-csv-truckCost"]'))
            expect(stub.getAnchor()?.getAttribute('download')).toBe('truck-cost-2026-06-01-to-2026-11-30.csv')
        } finally {
            stub.restore()
        }
    })

    it('shows an empty outstanding state with a disabled CSV when there are no open invoices', async () => {
        await mountPage()
        await clickTab(/Outstanding and ageing/)
        expect(q('[data-testid="reports-outstanding-empty"]')).not.toBeNull()
        expect((q('[data-testid="reports-csv-outstanding"]') as HTMLButtonElement).disabled).toBe(true)
    })

    it('shows outstanding money by client and downloads a CSV whose headers match the table', async () => {
        // Issued 45 days ago with no payment terms on file: 45 days past the invoice date, bucket 31-60.
        const issued = new Date(Date.now() - 45 * 86_400_000).toISOString()
        h.listClients.mockResolvedValue([{ id: 'c-1', client_name: 'Acme', status: 'active', payment_terms_days: 0 }])
        h.listInvoices.mockResolvedValue([
            { id: 'i-1', client_id: 'c-1', status: 'issued', total_paise: 100000, paid_paise: 0, created_at: issued },
            { id: 'i-2', client_id: 'c-1', status: 'paid', total_paise: 5000, paid_paise: 5000, created_at: issued },
        ])
        await mountPage()
        await clickTab(/Outstanding and ageing/)

        const headers = Array.from((q('#panel-outstanding') as HTMLElement).querySelectorAll('thead th')).map((th) => th.textContent)
        expect(headers).toEqual([
            'Client',
            'Open invoices',
            'Outstanding (INR)',
            'Not yet due (INR)',
            '0-30 days (INR)',
            '31-60 days (INR)',
            '61-90 days (INR)',
            '90+ days (INR)',
        ])
        expect(text()).toContain('Acme')
        expect((q('[data-testid="reports-csv-outstanding"]') as HTMLButtonElement).disabled).toBe(false)

        const stub = stubDownload()
        try {
            await click(q('[data-testid="reports-csv-outstanding"]'))
            const csv = await blobText(stub.blobs[0])
            const lines = csv.trimEnd().split('\r\n')
            expect(lines[0]).toBe(headers.join(','))
            expect(lines[1]).toBe('Acme,1,1000.00,0.00,0.00,1000.00,0.00,0.00')
            expect(lines[2]).toBe('TOTAL,1,1000.00,0.00,0.00,1000.00,0.00,0.00')
            expect(stub.getAnchor()?.getAttribute('download')).toMatch(/^outstanding-\d{4}-\d{2}-\d{2}\.csv$/)
        } finally {
            stub.restore()
        }
    })

    it('downloads the tyres CSV through a blob with the report contents', async () => {
        await mountPage()
        await clickTab(/Tyres/)
        expect((q('[data-testid="reports-csv-tyres"]') as HTMLButtonElement).disabled).toBe(false)
        const stub = stubDownload()
        try {
            await click(q('[data-testid="reports-csv-tyres"]'))
            expect(stub.blobs.length).toBe(1)
            const csv = await blobText(stub.blobs[0])
            expect(csv).toContain('Serial')
            expect(csv).toContain('MRF')
            expect(stub.getAnchor()?.getAttribute('download')).toBe('tyres.csv')
            expect(stub.revoked).toContain('blob:mock-reports')
            expect(h.toastSuccess).toHaveBeenCalledWith('Downloaded tyres.csv')
        } finally {
            stub.restore()
        }
    })
})

// Launch a11y audit item 6: the truck cost scroll region has its own accessible name.
describe('AgencyReportsPage landmarks (a11y audit item 6)', () => {
    it('names the truck cost scroll region uniquely and makes it keyboard reachable', async () => {
        await mountPage()
        const region = q('[aria-label="Truck cost table"]') as HTMLElement | null
        expect(region).not.toBeNull()
        expect(region!.getAttribute('role')).toBe('region')
        expect(region!.getAttribute('tabindex')).toBe('0')
        expect(q('[role="region"][aria-labelledby="truck-cost-heading"]')).toBeNull()
    })
})
