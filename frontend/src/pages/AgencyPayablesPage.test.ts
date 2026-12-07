import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Issue #71 payables page: loading, denied, load-error, summary and ageing, tab switching, client-side validation
// and a typed refusal from the database (overpayment) shown in place. The API and access hook are mocked.

const h = vi.hoisted(() => ({
  access: { canAct: vi.fn(() => true), canRead: vi.fn(() => true), deniedTitle: 'Your staff role (Finance) cannot do this.' },
  listVendors: vi.fn(),
  listBills: vi.fn(),
  listPayments: vi.fn(),
  listAdvances: vi.fn(),
  listRecoveries: vi.fn(),
  listEmployedDrivers: vi.fn(),
  recordPayment: vi.fn(),
  createBill: vi.fn(),
  reversePayment: vi.fn(),
  reverseRecovery: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}))

vi.mock('../hooks/useAgencyAccess', () => ({ useAgencyAccess: () => h.access }))
vi.mock('react-hot-toast', () => ({ default: { error: h.toastError, success: h.toastSuccess } }))
vi.mock('../utils/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('../services/agencyPayablesApi', async () => {
  const actual = await vi.importActual<typeof import('../services/agencyPayablesApi')>('../services/agencyPayablesApi')
  return {
    PAYMENT_MODES: actual.PAYMENT_MODES,
    agencyPayablesApi: {
      listVendors: h.listVendors,
      listBills: h.listBills,
      listPayments: h.listPayments,
      listAdvances: h.listAdvances,
      listRecoveries: h.listRecoveries,
      listEmployedDrivers: h.listEmployedDrivers,
      recordPayment: h.recordPayment,
      createBill: h.createBill,
      saveVendor: vi.fn(),
      cancelBill: vi.fn(),
      giveAdvance: vi.fn(),
      recoverAdvance: vi.fn(),
      cancelAdvance: vi.fn(),
      reversePayment: h.reversePayment,
      reverseRecovery: h.reverseRecovery,
    },
  }
})

import AgencyPayablesPage from './AgencyPayablesPage'
import { parseSubscriptionError } from '../lib/billingState'
import { SubscriptionLimitError } from '../lib/subscriptionGuard'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let container: HTMLDivElement | null = null
let root: Root | null = null

const VENDOR = { id: 'v-1', name: 'Ramesh Trucks', phone: null, notes: null, version: 1 }
const BILL = {
  id: 'b-1',
  vendor_id: 'v-1',
  job_id: null,
  bill_no: 'INV-7',
  bill_date: '2026-11-01',
  amount_paise: 500000,
  paid_paise: 0,
  status: 'open',
  notes: null,
  created_at: '2026-11-01T00:00:00Z',
}

function seedHappyPath() {
  h.listVendors.mockResolvedValue([VENDOR])
  h.listBills.mockResolvedValue([BILL])
  h.listPayments.mockResolvedValue([])
  h.listAdvances.mockResolvedValue([])
  h.listRecoveries.mockResolvedValue([])
  h.listEmployedDrivers.mockResolvedValue([])
}

beforeEach(() => {
  vi.clearAllMocks()
  h.access.canAct.mockReturnValue(true)
  seedHappyPath()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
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

async function flush() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
}

async function mount() {
  await act(async () => {
    root!.render(createElement(AgencyPayablesPage))
  })
  await flush()
}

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

describe('AgencyPayablesPage', () => {
  it('shows a labelled loading state while the ledger loads', async () => {
    h.listVendors.mockReturnValue(new Promise(() => {}))
    await mount()
    expect(q('[data-testid="payables-loading"]')).not.toBeNull()
    expect(q('[role="status"]')?.textContent).toContain('Loading payables')
  })

  it('refuses the page when the caller cannot act on payables and never reads the ledger', async () => {
    h.access.canAct.mockReturnValue(false)
    await mount()
    expect(q('[data-testid="payables-denied"]')).not.toBeNull()
    expect(text()).toContain('You do not have access to payables')
    expect(h.listVendors).not.toHaveBeenCalled()
  })

  it('shows a retryable error when the ledger cannot load', async () => {
    h.listBills.mockRejectedValue(new Error('network down'))
    await mount()
    expect(q('[data-testid="payables-error"]')).not.toBeNull()
    expect(q('[data-testid="payables-error"] [role="alert"]')).not.toBeNull()
    expect(button(/try again/i)).toBeDefined()
  })

  it('shows the owed total with its ageing and switches to the payments tab', async () => {
    await mount()
    expect(q('[data-testid="payables-total"]')?.textContent).toContain('5,000')
    expect(text()).toContain('Over 90 days')
    const tabs = Array.from((container as HTMLElement).querySelectorAll('[role="tab"]'))
    expect(tabs.map((t) => t.textContent)).toEqual(['Vendors and bills', 'Payments', 'Driver advances'])
    await click(tabs[1])
    expect(q('#payables-panel-payments')).not.toBeNull()
    expect(text()).toContain('No payments recorded yet.')
  })

  it('blocks a bill with no vendor on the device before calling the database', async () => {
    await mount()
    await setValue(q('#bill-no'), 'INV-9')
    await setValue(q('#bill-amount'), '1000')
    await click(button(/save bill/i))
    expect(text()).toContain('Choose the vendor for this bill.')
    expect(h.createBill).not.toHaveBeenCalled()
  })

  it('shows the database overpayment refusal in place and does not report success', async () => {
    h.recordPayment.mockResolvedValue({ ok: false, error: 'overpayment', message: 'This payment is more than the balance due (₹5,000.00).', outstandingPaise: 500000 })
    await mount()
    await click((container as HTMLElement).querySelectorAll('[role="tab"]')[1])
    await setValue(q('#pay-bill'), 'b-1')
    await setValue(q('#pay-amount'), '6000')
    await click(button(/record payment/i))
    const alert = q('#payables-panel-payments [role="alert"]')
    expect(alert?.textContent).toContain('more than the balance due')
    expect(h.toastSuccess).not.toHaveBeenCalled()
    expect(h.recordPayment).toHaveBeenCalledWith(expect.objectContaining({ billId: 'b-1', amountPaise: 600000, mode: 'bank' }))
  })

  it('a subscription refusal on a payment shows the plain prompt above the form, not an inline refusal, and reports no success', async () => {
    const info = parseSubscriptionError({
      code: 'SB002',
      message: 'SB002 SUBSCRIPTION',
      details: JSON.stringify({ code: 'SB002', resource: 'settlement', limit: null, used: null, plan: 'starter', status: 'expired' }),
    })
    expect(info).not.toBeNull()
    h.recordPayment.mockRejectedValue(new SubscriptionLimitError(info!))
    await mount()
    await click((container as HTMLElement).querySelectorAll('[role="tab"]')[1])
    await setValue(q('#pay-bill'), 'b-1')
    await setValue(q('#pay-amount'), '1000')
    await click(button(/record payment/i))
    expect(text()).toContain(info!.message)
    expect(q('#payables-panel-payments [role="alert"]')).toBeNull()
    expect(h.toastSuccess).not.toHaveBeenCalled()
  })
})

describe('AgencyPayablesPage reversals (MONEY-4)', () => {
  const PAYMENT = { id: 'p-1', bill_id: 'b-1', amount_paise: 200000, paid_on: '2026-11-05', mode: 'bank', reference: 'UTR1', created_at: '2026-11-05T00:00:00Z', reverses_payment_id: null, reversal_reason: null }
  const CONTRA = { ...PAYMENT, id: 'p-2', amount_paise: -200000, reverses_payment_id: 'p-1', reversal_reason: 'Paid the wrong bill', created_at: '2026-11-06T00:00:00Z' }
  const ADVANCE = { id: 'a-1', driver_id: 'd-1', amount_paise: 50000, given_on: '2026-11-01', reason: 'Fuel', status: 'open', recovered_paise: 20000, created_at: '2026-11-01T00:00:00Z' }
  const RECOVERY = { id: 'r-1', advance_id: 'a-1', amount_paise: 20000, recovered_on: '2026-11-03', note: null, created_at: '2026-11-03T00:00:00Z', reverses_recovery_id: null, reversal_reason: null }
  const tab = (i: number) => (container as HTMLElement).querySelectorAll('[role="tab"]')[i]

  async function reverseWith(id: string, reason: string) {
    await click(button(/^Reverse$/))
    await act(async () => {
      const el = q(`#reverse-reason-${id}`) as HTMLTextAreaElement
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(el, reason)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click(button(/Confirm reverse/))
  }

  it('reverses a vendor payment with a reason and reloads the ledger', async () => {
    h.listBills.mockResolvedValue([{ ...BILL, paid_paise: 200000, status: 'part_paid' }])
    h.listPayments.mockResolvedValue([PAYMENT])
    h.reversePayment.mockResolvedValue({ ok: true, paymentId: 'p-2', billStatus: 'open', balancePaise: 500000, replay: false })
    await mount()
    await click(tab(1))
    const loads = h.listPayments.mock.calls.length
    await reverseWith('p-1', 'Paid the wrong bill')
    expect(h.reversePayment).toHaveBeenCalledWith({ paymentId: 'p-1', reason: 'Paid the wrong bill', idempotencyKey: expect.any(String) })
    expect(h.toastSuccess).toHaveBeenCalledWith('Payment reversed')
    expect(h.listPayments.mock.calls.length).toBe(loads + 1)
  })

  it('marks a reversed payment and its reversal row, offers Reverse on neither, and lets the bill be cancelled', async () => {
    h.listPayments.mockResolvedValue([CONTRA, PAYMENT])
    await mount()
    expect(button(/^Cancel bill$/)).toBeDefined()
    await click(tab(1))
    const panel = q('#payables-panel-payments')?.textContent ?? ''
    expect(panel).toContain('Reversed')
    expect(panel).toContain('Reversal: Paid the wrong bill')
    expect(panel).toContain('-₹2,000.00')
    expect(button(/^Reverse$/)).toBeUndefined()
  })

  it('a bill with a payment that is not reversed cannot be cancelled', async () => {
    h.listPayments.mockResolvedValue([PAYMENT])
    await mount()
    expect(button(/^Cancel bill$/)).toBeUndefined()
  })

  it('lists recoveries under driver advances and reverses one with a reason', async () => {
    h.listAdvances.mockResolvedValue([ADVANCE])
    h.listRecoveries.mockResolvedValue([RECOVERY])
    h.listEmployedDrivers.mockResolvedValue([{ driverId: 'd-1', fullName: 'Asha Verma' }])
    h.reverseRecovery.mockResolvedValue({ ok: true, recoveryId: 'r-2', advanceStatus: 'open', outstandingPaise: 50000, replay: false })
    await mount()
    await click(tab(2))
    expect(q('[aria-label="Advance recoveries"]')?.textContent).toContain('Asha Verma')
    await reverseWith('r-1', 'Typed twice')
    expect(h.reverseRecovery).toHaveBeenCalledWith({ recoveryId: 'r-1', reason: 'Typed twice', idempotencyKey: expect.any(String) })
    expect(h.toastSuccess).toHaveBeenCalledWith('Recovery reversed')
  })

  it('shows a refusal in place and the subscription prompt for a read-only plan', async () => {
    h.listPayments.mockResolvedValue([PAYMENT])
    h.reversePayment.mockResolvedValueOnce({ ok: false, error: 'already_reversed', message: 'This entry is already reversed.' })
    await mount()
    await click(tab(1))
    await reverseWith('p-1', 'Wrong')
    expect(q('#payables-panel-payments [role="alert"]')?.textContent).toContain('already reversed')
    const info = parseSubscriptionError({
      code: 'SB002',
      message: 'SB002 SUBSCRIPTION',
      details: JSON.stringify({ code: 'SB002', resource: 'settlement', limit: null, used: null, plan: 'starter', status: 'expired' }),
    })
    h.reversePayment.mockRejectedValueOnce(new SubscriptionLimitError(info!))
    await click(button(/Confirm reverse/))
    expect(text()).toContain(info!.message)
    expect(h.toastSuccess).not.toHaveBeenCalled()
  })
})

describe('AgencyPayablesPage advances and payroll (MONEY-15)', () => {
  it('warns on the advance form that payroll does not deduct these advances and an advance belongs in one place', async () => {
    seedHappyPath()
    h.listEmployedDrivers.mockResolvedValue([{ driverId: 'd-1', fullName: 'Asha Verma' }])
    await mount()
    await click((container as HTMLElement).querySelectorAll('[role="tab"]')[2])
    const note = q('[data-testid="advance-payroll-note"]')!.textContent!
    expect(note).toContain('not deducted at payroll close')
    expect(note).toContain('Advance (already given)')
    expect(note).toContain('recovered twice')
  })
})
