import { act } from 'react'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UserFacingError } from '../utils/userFacingError'

// Truck profitability page: loading, error with retry, denial, empty trucks, a populated report with
// warnings, the agency level list, period validation (order and the 366-day limit), and the CSV download
// through the accounting export's blob mechanism. The service is mocked; the figures are the database shape.

const h = vi.hoisted(() => ({
  getReport: vi.fn(),
  downloadAccountingFile: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}))

vi.mock('react-hot-toast', () => ({ default: { error: h.toastError, success: h.toastSuccess } }))
vi.mock('../utils/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('../components/accounting/AccountingExportMenu', () => ({ downloadAccountingFile: h.downloadAccountingFile }))
vi.mock('../services/agencyProfitabilityApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/agencyProfitabilityApi')>()
  return { ...actual, agencyProfitabilityApi: { getReport: h.getReport } }
})

import AgencyProfitabilityPage from './AgencyProfitabilityPage'

const REPORT = {
  ok: true as const,
  report: {
    from: '2026-11-01',
    to: '2026-11-30',
    trucks: [
      {
        truckId: 't-1',
        rcNumber: 'TN-01',
        vehicleType: 'Tipper',
        revenuePaise: 666667,
        invoiceCount: 1,
        directCostPaise: 201000,
        marginPaise: 465667,
        costs: { fuel: 50000, toll: 10000, maintenance: 0, driverAllowance: 0, insurance: 0, permit: 0, other: 0, tyre: 0, driverTripPay: 101000, hiredVendor: 40000 },
        distanceKm: 100,
        tripJobCount: 1,
        fuelLogRows: 1,
        fuelOverlap: true,
      },
      {
        truckId: 't-2',
        rcNumber: 'TN-02',
        vehicleType: 'Trailer',
        revenuePaise: 333333,
        invoiceCount: 1,
        directCostPaise: 530000,
        marginPaise: -196667,
        costs: { fuel: 0, toll: 0, maintenance: 30000, driverAllowance: 0, insurance: 0, permit: 0, other: 0, tyre: 450000, driverTripPay: 50000, hiredVendor: 0 },
        distanceKm: null,
        tripJobCount: 1,
        fuelLogRows: 0,
        fuelOverlap: false,
      },
    ],
    unattributed: { revenuePaise: 200000, invoiceCount: 1 },
    agencyLevel: {
      expenseByCategory: { insurance: 99000 },
      expensesPaise: 99000,
      basePayPaise: 300000,
      driverTripPayUnassignedPaise: 0,
      hiredVendorUnassignedPaise: 25000,
      totalPaise: 424000,
    },
    totals: {
      truckRevenuePaise: 1000000,
      unattributedRevenuePaise: 200000,
      revenuePaise: 1200000,
      directCostPaise: 731000,
      truckMarginPaise: 269000,
      agencyLevelCostPaise: 424000,
      netMarginPaise: 45000,
      distanceKm: 100,
      cashCollectedPaise: 300000,
    },
    gaps: {
      invoicesUnattributed: 1,
      invoicesUnattributedPaise: 200000,
      expensesWithoutTruck: 1,
      vendorBillsWithoutJob: 1,
      vendorBillsJobWithoutTruck: 0,
      openPayrollPeriods: 0,
      tyreCostNotRecorded: 1,
      fuelOverlapTrucks: 1,
      invoicesUncollected: 2,
      uncollectedPaise: 900000,
    },
  },
}

const EMPTY = {
  ok: true as const,
  report: {
    ...REPORT.report,
    trucks: [],
    unattributed: { revenuePaise: 0, invoiceCount: 0 },
    totals: { ...REPORT.report.totals, truckRevenuePaise: 0, directCostPaise: 0, truckMarginPaise: 0, unattributedRevenuePaise: 0, revenuePaise: 0, netMarginPaise: 0, distanceKm: 0, cashCollectedPaise: 0 },
    agencyLevel: { expenseByCategory: {}, expensesPaise: 0, basePayPaise: 0, driverTripPayUnassignedPaise: 0, hiredVendorUnassignedPaise: 0, totalPaise: 0 },
    gaps: { invoicesUnattributed: 0, invoicesUnattributedPaise: 0, expensesWithoutTruck: 0, vendorBillsWithoutJob: 0, vendorBillsJobWithoutTruck: 0, openPayrollPeriods: 0, tyreCostNotRecorded: 0, fuelOverlapTrucks: 0, invoicesUncollected: 0, uncollectedPaise: 0 },
  },
}

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root | null = null
let container: HTMLElement | null = null

async function mountPage(): Promise<HTMLElement> {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root!.render(createElement(AgencyProfitabilityPage))
    await new Promise((r) => setTimeout(r, 0))
  })
  return container
}

beforeEach(() => {
  vi.clearAllMocks()
  h.getReport.mockResolvedValue(REPORT)
})

afterEach(async () => {
  if (root) {
    await act(async () => root!.unmount())
    root = null
  }
  container?.remove()
  container = null
})

const text = () => (container as HTMLElement).textContent || ''
const q = (sel: string) => (container as HTMLElement).querySelector(sel)
const button = (re: RegExp) =>
  Array.from((container as HTMLElement).querySelectorAll('button')).find((b) => re.test(b.textContent || '')) as HTMLButtonElement | undefined

async function setInput(id: string, value: string) {
  const input = q(`#${id}`) as HTMLInputElement
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setter.call(input, value)
    input.dispatchEvent(new Event('change', { bubbles: true }))
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function clickButton(re: RegExp) {
  const b = button(re)
  expect(b, `button ${re}`).toBeTruthy()
  await act(async () => {
    b!.click()
    await new Promise((r) => setTimeout(r, 0))
  })
}

describe('AgencyProfitabilityPage', () => {
  it('shows a loading status while the report is pending', async () => {
    h.getReport.mockReturnValue(new Promise(() => {}))
    await mountPage()
    expect(q('[role="status"]')?.textContent).toContain('Loading profitability')
  })

  it('renders the summary, per-truck rows, the unattributed and total rows, the warnings and the agency level list', async () => {
    await mountPage()
    expect(h.getReport).toHaveBeenCalledTimes(1)
    expect(text()).toContain('Truck profitability')
    expect(q('[data-testid="profitability-row-TN-01"]')).toBeTruthy()
    expect(q('[data-testid="profitability-row-TN-02"]')).toBeTruthy()
    expect(q('[data-testid="profitability-row-unattributed"]')?.textContent).toContain('₹2,000.00')
    expect(q('[data-testid="profitability-row-total"]')?.textContent).toContain('₹10,000.00')
    expect(q('[data-testid="profitability-margin"]')?.textContent).toContain('₹2,690.00')
    expect(q('[data-testid="profitability-cash"]')?.textContent).toContain('₹3,000.00')
    expect(q('[data-testid="profitability-warning-invoicesUnattributed"]')).toBeTruthy()
    expect(q('[data-testid="profitability-warning-tyreCostNotRecorded"]')?.textContent).toContain('Tyre cost not recorded for 1 tyre.')
    expect(q('[data-testid="profitability-warning-invoicesUncollected"]')?.textContent).toContain('invoiced, not collected')
    expect(q('[data-testid="profitability-warning-openPayrollPeriods"]')).toBeNull()
    expect(q('[data-testid="profitability-agency-list"]')?.textContent).toContain('Agency level total')
    expect(text()).toContain('TN-02')
  })

  it('shows an empty state when the agency has no trucks yet, and still shows agency level costs', async () => {
    h.getReport.mockResolvedValue(EMPTY)
    await mountPage()
    expect(q('[data-testid="profitability-empty"]')?.textContent).toContain('No trucks yet')
    expect(q('[data-testid="profitability-agency-list"]')).toBeTruthy()
  })

  it('shows a retryable error when the load fails for a network reason, and retries on click', async () => {
    h.getReport.mockRejectedValueOnce(new Error('network down'))
    await mountPage()
    expect(q('[role="alert"]')?.textContent).toContain('Could not load the profitability report')
    h.getReport.mockResolvedValue(REPORT)
    await clickButton(/try again/i)
    expect(h.getReport).toHaveBeenCalledTimes(2)
    expect(q('[data-testid="profitability-table"]')).toBeTruthy()
  })

  it('shows the permission state, not an error, for a role the database refuses', async () => {
    h.getReport.mockRejectedValue(new UserFacingError('Your access scope does not allow this action.'))
    await mountPage()
    expect(q('[data-testid="profitability-denied"]')?.textContent).toContain('You do not have access to truck profitability')
    expect(q('[role="alert"]')).toBeNull()
  })

  it('refuses a start date after the end date without calling the database', async () => {
    await mountPage()
    h.getReport.mockClear()
    await setInput('profitability-from', '2026-11-20')
    await setInput('profitability-to', '2026-11-10')
    await clickButton(/apply period/i)
    expect(h.getReport).not.toHaveBeenCalled()
    expect(text()).toContain('The start date must be on or before the end date.')
  })

  it('refuses a period longer than 366 days before calling the database', async () => {
    await mountPage()
    h.getReport.mockClear()
    await setInput('profitability-from', '2025-01-01')
    await setInput('profitability-to', '2026-01-02')
    await clickButton(/apply period/i)
    expect(h.getReport).not.toHaveBeenCalled()
    expect(text()).toContain('Choose a period of 366 days or fewer.')
  })

  it('loads the chosen period when a valid range is applied', async () => {
    await mountPage()
    h.getReport.mockClear()
    await setInput('profitability-from', '2026-10-01')
    await setInput('profitability-to', '2026-10-31')
    await clickButton(/apply period/i)
    expect(h.getReport).toHaveBeenCalledWith('2026-10-01', '2026-10-31')
  })

  it('downloads the CSV for the loaded period through the accounting export', async () => {
    await mountPage()
    const csv = q('[data-testid="profitability-csv"]') as HTMLButtonElement
    expect(csv.disabled).toBe(false)
    await clickButton(/download csv/i)
    expect(h.downloadAccountingFile).toHaveBeenCalledTimes(1)
    const arg = h.downloadAccountingFile.mock.calls[0][0] as { filename: string; mimeType: string; content: string }
    expect(arg.filename).toMatch(/^truck-profitability-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv$/)
    expect(arg.mimeType).toBe('text/csv;charset=utf-8')
    expect(arg.content.startsWith('Truck,Vehicle type,Revenue (INR)')).toBe(true)
    expect(h.toastSuccess).toHaveBeenCalled()
  })

  it('keeps the CSV button disabled when there is no report to download', async () => {
    h.getReport.mockRejectedValue(new Error('network down'))
    await mountPage()
    expect(q('[data-testid="profitability-csv"]')).toBeNull()
  })

  it('sorts the trucks by a column header when its button is clicked', async () => {
    await mountPage()
    await clickButton(/^Truck/)
    const rows = Array.from((container as HTMLElement).querySelectorAll('tbody tr[data-testid^="profitability-row-TN"]')).map((r) => r.getAttribute('data-testid'))
    expect(rows).toEqual(['profitability-row-TN-01', 'profitability-row-TN-02'])
  })
})
