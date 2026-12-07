import { beforeEach, describe, expect, it, vi } from 'vitest'

const rpcMock = vi.hoisted(() => vi.fn())
const fromMock = vi.hoisted(() => vi.fn())

// The real SupabaseClient methods depend on `this`; these wrappers fail loudly unless the service calls them as methods.
vi.mock('../lib/supabase', () => {
  const client: Record<string, unknown> = {}
  client.rpc = function (this: unknown, ...args: unknown[]) {
    if (this !== client) throw new TypeError('supabase.rpc called without its client as this')
    return rpcMock(...args)
  }
  client.from = function (this: unknown, ...args: unknown[]) {
    if (this !== client) throw new TypeError('supabase.from called without its client as this')
    return fromMock(...args)
  }
  return { supabase: client }
})

import { agencyPayablesApi } from './agencyPayablesApi'
import { UserFacingError } from '../utils/userFacingError'
import { SubscriptionLimitError } from '../lib/subscriptionGuard'

/** A select chain: order(...) repeats, range(from, to) resolves one page. */
function pagedTable(pages: unknown[][]) {
  let call = 0
  const chain = {
    order: () => chain,
    range: async () => ({ data: pages[call++] ?? [], error: null }),
  }
  return { select: () => chain }
}

const billInput = {
  vendorId: 'v-1',
  jobId: null,
  billNo: '  INV-7  ',
  billDate: '2026-11-10',
  amountPaise: 150000,
  notes: '  ',
  idempotencyKey: 'key-bill',
}

describe('agencyPayablesApi reads', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('reads every page until a short page and converts bigint-as-string amounts to numbers', async () => {
    const full = Array.from({ length: 1000 }, (_, i) => ({ id: `b${i}`, vendor_id: 'v', job_id: null, bill_no: `N${i}`, bill_date: '2026-11-01', amount_paise: '100', paid_paise: '0', status: 'open', notes: null, created_at: 'x' }))
    const rest = [{ id: 'last', vendor_id: 'v', job_id: null, bill_no: 'L', bill_date: '2026-11-01', amount_paise: '250', paid_paise: '50', status: 'part_paid', notes: null, created_at: 'x' }]
    fromMock.mockReturnValue(pagedTable([full, rest]))
    const bills = await agencyPayablesApi.listBills()
    expect(fromMock).toHaveBeenCalledWith('agency_vendor_bills')
    expect(bills).toHaveLength(1001)
    expect(bills[1000]).toMatchObject({ id: 'last', amount_paise: 250, paid_paise: 50 })
  })

  it('maps a failed read to a user-facing error, never the raw message', async () => {
    fromMock.mockReturnValue({
      select: () => ({
        order: () => ({ order: () => ({ range: async () => ({ data: null, error: { message: 'relation "x" leaks internals' } }) }) }),
      }),
    })
    await expect(agencyPayablesApi.listVendors()).rejects.toThrow(new UserFacingError('Failed to load vendors'))
  })

  it('lists employed driver names from the scope-gated RPC', async () => {
    rpcMock.mockResolvedValueOnce({
      data: [
        { driver_id: 'd-1', full_name: 'Asha Verma' },
        { driver_id: 'd-2', full_name: '' },
      ],
      error: null,
    })
    await expect(agencyPayablesApi.listEmployedDrivers()).resolves.toEqual([
      { driverId: 'd-1', fullName: 'Asha Verma' },
      { driverId: 'd-2', fullName: 'Driver' },
    ])
    expect(rpcMock).toHaveBeenCalledWith('agency_employed_drivers', {})
  })
})

describe('agencyPayablesApi commands', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('creates a bill with trimmed inputs and returns the new id', async () => {
    rpcMock.mockResolvedValueOnce({ data: { ok: true, bill_id: 'bill-1', replay: false }, error: null })
    await expect(agencyPayablesApi.createBill(billInput)).resolves.toEqual({ ok: true, billId: 'bill-1', replay: false })
    expect(rpcMock).toHaveBeenCalledWith('agency_vendor_bill_create', {
      p_vendor_id: 'v-1',
      p_job_id: null,
      p_bill_no: '  INV-7  ',
      p_bill_date: '2026-11-10',
      p_amount_paise: 150000,
      p_notes: null,
      p_idempotency_key: 'key-bill',
    })
  })

  it('returns a typed refusal for overpayment with the balance due in the message', async () => {
    rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'overpayment', outstanding_paise: 50000 }, error: null })
    const result = await agencyPayablesApi.recordPayment({ billId: 'b', amountPaise: 60000, paidOn: '2026-11-10', mode: 'bank', reference: '', idempotencyKey: 'k' })
    expect(result).toMatchObject({ ok: false, error: 'overpayment', outstandingPaise: 50000 })
    expect(result.ok === false && result.message).toContain('balance due')
  })

  it('returns a payment result with the new bill status and balance', async () => {
    rpcMock.mockResolvedValueOnce({ data: { ok: true, payment_id: 'p-1', bill_status: 'part_paid', balance_paise: 30000, replay: false }, error: null })
    await expect(
      agencyPayablesApi.recordPayment({ billId: 'b', amountPaise: 20000, paidOn: '2026-11-10', mode: 'upi', reference: 'UPI-1', idempotencyKey: 'k' })
    ).resolves.toEqual({ ok: true, paymentId: 'p-1', billStatus: 'part_paid', balancePaise: 30000, replay: false })
  })

  it('maps an unknown refusal code to the fallback message', async () => {
    rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'something_new' }, error: null })
    const result = await agencyPayablesApi.cancelAdvance('a-1')
    expect(result).toEqual({ ok: false, error: 'unknown', message: 'Failed to cancel advance' })
  })

  it('passes an approved controlled exception through and redacts any other database text', async () => {
    rpcMock.mockResolvedValueOnce({ data: null, error: { message: 'Agency approval is required.' } })
    await expect(agencyPayablesApi.cancelBill('b-1')).rejects.toThrow(new UserFacingError('Agency approval is required.'))
    rpcMock.mockResolvedValueOnce({ data: null, error: { message: 'duplicate key value violates unique constraint "x"' } })
    await expect(agencyPayablesApi.cancelBill('b-1')).rejects.toThrow(new UserFacingError('Failed to cancel bill'))
  })

  it('treats a response with no ok flag as a failure, not a success', async () => {
    rpcMock.mockResolvedValueOnce({ data: { bill_id: 'x' }, error: null })
    await expect(agencyPayablesApi.createBill(billInput)).rejects.toThrow(new UserFacingError('Failed to save bill'))
  })

  it('sends the vendor version for an update and null for a create', async () => {
    rpcMock.mockResolvedValueOnce({ data: { ok: true, vendor_id: 'v-1', version: 3 }, error: null })
    await agencyPayablesApi.saveVendor({ vendorId: 'v-1', name: 'Ramesh', phone: ' 98765 43210 ', notes: '', expectedVersion: 2 })
    expect(rpcMock).toHaveBeenLastCalledWith('agency_vendor_save', {
      p_vendor_id: 'v-1',
      p_name: 'Ramesh',
      p_phone: '98765 43210',
      p_notes: null,
      p_expected_version: 2,
    })
    rpcMock.mockResolvedValueOnce({ data: { ok: true, vendor_id: 'v-2', version: 1 }, error: null })
    await agencyPayablesApi.saveVendor({ vendorId: null, name: 'New', phone: '', notes: '', expectedVersion: null })
    expect(rpcMock).toHaveBeenLastCalledWith('agency_vendor_save', expect.objectContaining({ p_vendor_id: null, p_expected_version: null }))
  })

  it('surfaces a stale vendor version as a typed refusal with the current version', async () => {
    rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'version_conflict', current_version: 4 }, error: null })
    const result = await agencyPayablesApi.saveVendor({ vendorId: 'v-1', name: 'R', phone: '', notes: '', expectedVersion: 2 })
    expect(result).toMatchObject({ ok: false, error: 'version_conflict', currentVersion: 4 })
  })

  it('sends the advance and recovery payloads with trimmed reasons', async () => {
    rpcMock.mockResolvedValueOnce({ data: { ok: true, advance_id: 'a-1', replay: false }, error: null })
    await agencyPayablesApi.giveAdvance({ driverId: 'd-1', amountPaise: 20000, givenOn: '2026-11-10', reason: ' Fuel ', idempotencyKey: 'k' })
    expect(rpcMock).toHaveBeenLastCalledWith('agency_driver_advance_give', expect.objectContaining({ p_reason: 'Fuel' }))
    rpcMock.mockResolvedValueOnce({ data: { ok: true, recovery_id: 'r-1', advance_status: 'recovered', outstanding_paise: 0, replay: false }, error: null })
    await expect(
      agencyPayablesApi.recoverAdvance({ advanceId: 'a-1', amountPaise: 20000, recoveredOn: '2026-11-11', note: '', idempotencyKey: 'k2' })
    ).resolves.toEqual({ ok: true, recoveryId: 'r-1', advanceStatus: 'recovered', outstandingPaise: 0, replay: false })
  })
})

describe('agencyPayablesApi reversals (MONEY-4)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('reverses a vendor payment with a trimmed reason and returns the bill state', async () => {
    rpcMock.mockResolvedValueOnce({
      data: { ok: true, payment_id: 'c-1', bill_id: 'b-1', bill_status: 'open', balance_paise: 150000, replay: false },
      error: null,
    })
    await expect(agencyPayablesApi.reversePayment({ paymentId: 'p-1', reason: ' Wrong bill ', idempotencyKey: 'k' })).resolves.toEqual({
      ok: true,
      paymentId: 'c-1',
      billStatus: 'open',
      balancePaise: 150000,
      replay: false,
    })
    expect(rpcMock).toHaveBeenCalledWith('agency_vendor_payment_reverse', { p_payment_id: 'p-1', p_reason: 'Wrong bill', p_idempotency_key: 'k' })
  })

  it('reverses a recovery and returns the advance state', async () => {
    rpcMock.mockResolvedValueOnce({
      data: { ok: true, recovery_id: 'c-2', advance_id: 'a-1', advance_status: 'open', outstanding_paise: 20000, replay: true },
      error: null,
    })
    await expect(agencyPayablesApi.reverseRecovery({ recoveryId: 'r-1', reason: 'Typed twice', idempotencyKey: 'k2' })).resolves.toEqual({
      ok: true,
      recoveryId: 'c-2',
      advanceStatus: 'open',
      outstandingPaise: 20000,
      replay: true,
    })
    expect(rpcMock).toHaveBeenCalledWith('agency_driver_advance_recovery_reverse', { p_recovery_id: 'r-1', p_reason: 'Typed twice', p_idempotency_key: 'k2' })
  })

  it.each([
    ['reason_required', 'Enter a reason for the reversal.'],
    ['already_reversed', 'This entry is already reversed.'],
    ['cannot_reverse_reversal', 'A reversal cannot be reversed. Record the entry again instead.'],
    ['payment_not_found', 'That payment was not found. Reload and try again.'],
    ['recovery_not_found', 'That recovery was not found. Reload and try again.'],
  ])('maps %s to a plain message', async (code, message) => {
    rpcMock.mockResolvedValueOnce({ data: { ok: false, error: code }, error: null })
    await expect(agencyPayablesApi.reversePayment({ paymentId: 'p', reason: 'x', idempotencyKey: 'k' })).resolves.toEqual({ ok: false, error: code, message })
  })

  it('maps a read-only subscription to the subscription prompt and a malformed success to the fallback', async () => {
    rpcMock.mockResolvedValueOnce({ data: { ok: true, recovery_id: 'c', advance_status: 'bogus', outstanding_paise: 0 }, error: null })
    await expect(agencyPayablesApi.reverseRecovery({ recoveryId: 'r', reason: 'x', idempotencyKey: 'k' })).rejects.toThrow(
      new UserFacingError('Failed to reverse recovery')
    )
    rpcMock.mockResolvedValueOnce({ data: null, error: { code: 'SB002', message: 'SB002: read only', details: '{"status":"expired"}' } })
    await expect(agencyPayablesApi.reversePayment({ paymentId: 'p', reason: 'x', idempotencyKey: 'k' })).rejects.toBeInstanceOf(
      SubscriptionLimitError
    )
  })

  it('reads the reversal link and reason with the payment and recovery rows', async () => {
    const select = vi.fn().mockReturnValue({ order: () => ({ order: () => ({ range: async () => ({ data: [], error: null }) }) }) })
    fromMock.mockReturnValue({ select })
    await agencyPayablesApi.listPayments()
    expect(String(select.mock.calls.at(-1)?.[0])).toContain('reverses_payment_id,reversal_reason')
    await agencyPayablesApi.listRecoveries()
    expect(String(select.mock.calls.at(-1)?.[0])).toContain('reverses_recovery_id,reversal_reason')
  })
})
