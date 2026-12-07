import { supabase } from '../lib/supabase'
import { formatPaise } from '../lib/rupees'
import { throwIfSubscriptionError } from '../lib/subscriptionGuard'
import { UserFacingError, portalDenialMessage } from '../utils/userFacingError'

/**
 * Agency payables and driver advances (issue #71): reads over finance-scoped RLS and the seven
 * SECURITY DEFINER commands of 20261207020000_agency_payables.sql. The database re-validates every
 * value; this module only shapes calls and results.
 *
 * Result contract (same as agencyExpensesApi): a business refusal is a typed RESULT, never an
 * exception; controlled database exceptions surface an approved plain message; anything else collapses
 * to the caller's fallback. supabase.rpc / supabase.from are always called as client methods.
 *
 * Subscription guard (20261208010000_payables_subscription_guard.sql): every command below is guarded
 * server-side. A SB002 (read-only) raised by the database becomes a SubscriptionLimitError so the page
 * shows the plain-language prompt, exactly as expenses do. These commands have no plan limit, so SB001,
 * SB003 and SB004 are not expected from them.
 */

export const PAYMENT_MODES = ['cash', 'bank', 'upi'] as const
export type PaymentMode = (typeof PAYMENT_MODES)[number]

export type BillStatus = 'open' | 'part_paid' | 'paid' | 'cancelled'
export type AdvanceStatus = 'open' | 'recovered' | 'cancelled'

export interface VendorRow {
  id: string
  name: string
  phone: string | null
  notes: string | null
  version: number
}

export interface BillRow {
  id: string
  vendor_id: string
  job_id: string | null
  bill_no: string
  bill_date: string
  amount_paise: number
  paid_paise: number
  status: BillStatus
  notes: string | null
  created_at: string
}

export interface PaymentRow {
  id: string
  bill_id: string
  amount_paise: number
  paid_on: string
  mode: PaymentMode
  reference: string | null
  created_at: string
  /** Set on a reversal row (MONEY-4): the payment this row cancels out. Its amount is negative. */
  reverses_payment_id: string | null
  /** Why the payment was reversed. Set only on a reversal row. */
  reversal_reason: string | null
}

export interface AdvanceRow {
  id: string
  driver_id: string
  amount_paise: number
  given_on: string
  reason: string | null
  status: AdvanceStatus
  recovered_paise: number
  created_at: string
}

export interface RecoveryRow {
  id: string
  advance_id: string
  amount_paise: number
  recovered_on: string
  note: string | null
  created_at: string
  /** Set on a reversal row (MONEY-4): the recovery this row cancels out. Its amount is negative. */
  reverses_recovery_id: string | null
  /** Why the recovery was reversed. Set only on a reversal row. */
  reversal_reason: string | null
}

export interface EmployedDriverName {
  driverId: string
  fullName: string
}

export type PayablesErrorCode =
  | 'forbidden_scope'
  | 'idempotency_key_required'
  | 'idempotency_key_reused'
  | 'name_required'
  | 'name_too_long'
  | 'phone_invalid'
  | 'notes_too_long'
  | 'name_exists'
  | 'vendor_not_found'
  | 'version_conflict'
  | 'bill_no_required'
  | 'bill_no_too_long'
  | 'bill_no_exists'
  | 'invalid_amount'
  | 'invalid_date'
  | 'future_date'
  | 'date_too_old'
  | 'job_not_found'
  | 'bill_not_found'
  | 'bill_cancelled'
  | 'bill_has_payments'
  | 'invalid_mode'
  | 'reference_too_long'
  | 'overpayment'
  | 'driver_not_employed'
  | 'reason_too_long'
  | 'advance_not_found'
  | 'advance_cancelled'
  | 'note_too_long'
  | 'over_recovery'
  | 'advance_has_recoveries'
  | 'reason_required'
  | 'already_reversed'
  | 'cannot_reverse_reversal'
  | 'payment_not_found'
  | 'recovery_not_found'
  | 'unknown'

export type Refusal = {
  ok: false
  error: PayablesErrorCode
  message: string
  outstandingPaise?: number
  currentVersion?: number
}

export type SaveVendorResult = { ok: true; vendorId: string; version: number } | Refusal
export type CreateBillResult = { ok: true; billId: string; replay: boolean } | Refusal
export type CancelBillResult = { ok: true; billId: string; replay: boolean } | Refusal
export type RecordPaymentResult =
  | { ok: true; paymentId: string; billStatus: BillStatus; balancePaise: number; replay: boolean }
  | Refusal
export type GiveAdvanceResult = { ok: true; advanceId: string; replay: boolean } | Refusal
export type RecoverAdvanceResult =
  | { ok: true; recoveryId: string; advanceStatus: AdvanceStatus; outstandingPaise: number; replay: boolean }
  | Refusal
export type CancelAdvanceResult = { ok: true; advanceId: string; replay: boolean } | Refusal
export type ReversePaymentResult =
  | { ok: true; paymentId: string; billStatus: BillStatus; balancePaise: number; replay: boolean }
  | Refusal
export type ReverseRecoveryResult =
  | { ok: true; recoveryId: string; advanceStatus: AdvanceStatus; outstandingPaise: number; replay: boolean }
  | Refusal

const STATIC_MESSAGES: Readonly<Record<Exclude<PayablesErrorCode, 'unknown'>, string>> = Object.freeze({
  forbidden_scope: 'Only finance staff and the owner can change payables. You can view them.',
  idempotency_key_required: 'This request could not be identified. Reload the page and try again.',
  idempotency_key_reused: 'This entry was already saved with different details. Check the form and save again.',
  name_required: 'Enter a vendor name.',
  name_too_long: 'The vendor name is too long. Keep it within 120 characters.',
  phone_invalid: 'Enter a valid phone number, digits only with an optional leading +.',
  notes_too_long: 'The note is too long. Keep it within 300 characters.',
  name_exists: 'A vendor with that name already exists.',
  vendor_not_found: 'That vendor was not found. Reload and try again.',
  version_conflict: 'This vendor changed. Reload to continue.',
  bill_no_required: 'Enter the bill number.',
  bill_no_too_long: 'The bill number is too long. Keep it within 40 characters.',
  bill_no_exists: 'This vendor already has a bill with that number.',
  invalid_amount: 'Enter an amount above zero and up to 10,00,00,000 rupees.',
  invalid_date: 'Choose a valid date.',
  future_date: 'The date cannot be in the future.',
  date_too_old: 'The date cannot be more than 5 years ago.',
  job_not_found: 'That job was not found for this agency.',
  bill_not_found: 'That bill was not found. Reload and try again.',
  bill_cancelled: 'This bill is cancelled, so no payment can be recorded.',
  bill_has_payments: 'This bill has payments that are not reversed, so it cannot be cancelled.',
  invalid_mode: 'Choose cash, bank or UPI.',
  reference_too_long: 'The reference is too long. Keep it within 100 characters.',
  overpayment: 'This payment is more than the balance due.',
  driver_not_employed: 'Only drivers employed by this agency can receive an advance.',
  reason_too_long: 'The reason is too long. Keep it within 300 characters.',
  advance_not_found: 'That advance was not found. Reload and try again.',
  advance_cancelled: 'This advance is cancelled, so nothing can be recovered.',
  note_too_long: 'The note is too long. Keep it within 300 characters.',
  over_recovery: 'This recovery is more than the amount still outstanding.',
  advance_has_recoveries: 'This advance has recoveries that are not reversed, so it cannot be cancelled.',
  reason_required: 'Enter a reason for the reversal.',
  already_reversed: 'This entry is already reversed.',
  cannot_reverse_reversal: 'A reversal cannot be reversed. Record the entry again instead.',
  payment_not_found: 'That payment was not found. Reload and try again.',
  recovery_not_found: 'That recovery was not found. Reload and try again.',
})

/** Controlled RAISE EXCEPTION texts; anything else is redacted to the fallback. */
const CONTROLLED_EXCEPTIONS: ReadonlySet<string> = new Set([
  'Agency approval is required.',
  'Your access scope does not allow this action.',
  'No agency profile found for this account.',
  'Multiple agency profiles found for this account.',
  'Sign-in is required.',
])

interface Envelope {
  ok?: unknown
  error?: unknown
  [key: string]: unknown
}

type RpcClient = {
  rpc: (name: string, params: Record<string, unknown>) => Promise<{ data: unknown; error: { message?: unknown } | null }>
}

/** The commands guarded by agency_subscription_assert (20261208010000, and the MONEY-4 reversals in 20261212021000). Other commands never map SB00x. */
const SUBSCRIPTION_GUARDED: ReadonlySet<string> = new Set([
  'agency_vendor_save',
  'agency_vendor_bill_create',
  'agency_vendor_bill_cancel',
  'agency_vendor_payment_record',
  'agency_driver_advance_give',
  'agency_driver_advance_recover',
  'agency_driver_advance_cancel',
  'agency_vendor_payment_reverse',
  'agency_driver_advance_recovery_reverse',
])

async function callRpc(name: string, args: Record<string, unknown>, fallback: string): Promise<Envelope> {
  // Call as a method: the client's rpc() relies on `this`; a detached call crashes.
  const client = supabase as unknown as RpcClient
  const { data, error } = await client.rpc(name, args)
  if (error) {
    if (SUBSCRIPTION_GUARDED.has(name)) throwIfSubscriptionError(error)
    const message = error.message
    throw new UserFacingError(typeof message === 'string' && CONTROLLED_EXCEPTIONS.has(message) ? message : fallback)
  }
  const envelope = (Array.isArray(data) ? data[0] : data) as Envelope | null | undefined
  if (!envelope || typeof envelope.ok !== 'boolean') throw new UserFacingError(fallback)
  return envelope
}

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

function refusal(envelope: Envelope, fallback: string): Refusal {
  const raw = envelope.error
  const code: PayablesErrorCode =
    typeof raw === 'string' && Object.prototype.hasOwnProperty.call(STATIC_MESSAGES, raw) ? (raw as PayablesErrorCode) : 'unknown'
  const outstandingPaise = num(envelope.outstanding_paise)
  const currentVersion = num(envelope.current_version)
  let message = code === 'unknown' ? fallback : STATIC_MESSAGES[code]
  if (code === 'overpayment' && outstandingPaise !== undefined) {
    message = `This payment is more than the balance due (${formatPaise(outstandingPaise)}).`
  }
  if (code === 'over_recovery' && outstandingPaise !== undefined) {
    message = `Only ${formatPaise(outstandingPaise)} is still outstanding on this advance.`
  }
  return {
    ok: false,
    error: code,
    message,
    ...(outstandingPaise !== undefined ? { outstandingPaise } : {}),
    ...(currentVersion !== undefined ? { currentVersion } : {}),
  }
}

const PAGE_SIZE = 1000

/**
 * Reads every row in PAGE_SIZE slices so the backend's response cap cannot silently truncate the ledger.
 * The sort ends with id so rows that share a date cannot repeat or drop between pages.
 */
async function readAll<T>(table: string, columns: string, fallback: string, orderColumn: string, ascending: boolean): Promise<T[]> {
  const client = supabase as unknown as { from: (name: string) => { select: (cols: string) => unknown } }
  const rows: T[] = []
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const query = (client.from(table).select(columns) as {
      order: (col: string, opts: { ascending: boolean }) => {
        order: (col: string, opts: { ascending: boolean }) => {
          range: (from: number, to: number) => Promise<{ data: unknown; error: unknown }>
        }
      }
    })
      .order(orderColumn, { ascending })
      .order('id', { ascending: true })
    const { data, error } = await query.range(offset, offset + PAGE_SIZE - 1)
    if (error) throw new UserFacingError(portalDenialMessage(error) ?? fallback)
    const page = (data ?? []) as T[]
    rows.push(...page)
    if (page.length < PAGE_SIZE) return rows
  }
}

const toNumber = (v: unknown): number => (typeof v === 'number' ? v : Number(v))

export const agencyPayablesApi = {
  listVendors: () =>
    readAll<VendorRow>('agency_vendors', 'id,name,phone,notes,version', 'Failed to load vendors', 'name', true),

  listBills: () =>
    readAll<BillRow>(
      'agency_vendor_bills',
      'id,vendor_id,job_id,bill_no,bill_date,amount_paise,paid_paise,status,notes,created_at',
      'Failed to load bills',
      'bill_date',
      false
    ).then((rows) => rows.map((r) => ({ ...r, amount_paise: toNumber(r.amount_paise), paid_paise: toNumber(r.paid_paise) }))),

  listPayments: () =>
    readAll<PaymentRow>(
      'agency_vendor_payments',
      'id,bill_id,amount_paise,paid_on,mode,reference,created_at,reverses_payment_id,reversal_reason',
      'Failed to load payments',
      'paid_on',
      false
    ).then((rows) => rows.map((r) => ({ ...r, amount_paise: toNumber(r.amount_paise) }))),

  listAdvances: () =>
    readAll<AdvanceRow>(
      'agency_driver_advances',
      'id,driver_id,amount_paise,given_on,reason,status,recovered_paise,created_at',
      'Failed to load driver advances',
      'given_on',
      false
    ).then((rows) => rows.map((r) => ({ ...r, amount_paise: toNumber(r.amount_paise), recovered_paise: toNumber(r.recovered_paise) }))),

  listRecoveries: () =>
    readAll<RecoveryRow>(
      'agency_driver_advance_recoveries',
      'id,advance_id,amount_paise,recovered_on,note,created_at,reverses_recovery_id,reversal_reason',
      'Failed to load advance recoveries',
      'recovered_on',
      false
    ).then((rows) => rows.map((r) => ({ ...r, amount_paise: toNumber(r.amount_paise) }))),

  /** Names for the employed drivers of the caller's agency (scope-gated RPC). Phone numbers are not used here. */
  async listEmployedDrivers(): Promise<EmployedDriverName[]> {
    const client = supabase as unknown as RpcClient
    const { data, error } = await client.rpc('agency_employed_drivers', {})
    if (error) throw new UserFacingError(portalDenialMessage(error) ?? 'Failed to load drivers')
    return ((data ?? []) as { driver_id: unknown; full_name: unknown }[]).map((d) => ({
      driverId: String(d.driver_id),
      fullName: typeof d.full_name === 'string' && d.full_name.trim() !== '' ? d.full_name : 'Driver',
    }))
  },

  async saveVendor(input: {
    vendorId: string | null
    name: string
    phone: string
    notes: string
    expectedVersion: number | null
  }): Promise<SaveVendorResult> {
    const fallback = 'Failed to save vendor'
    const envelope = await callRpc(
      'agency_vendor_save',
      {
        p_vendor_id: input.vendorId,
        p_name: input.name,
        p_phone: input.phone.trim() === '' ? null : input.phone.trim(),
        p_notes: input.notes.trim() === '' ? null : input.notes.trim(),
        p_expected_version: input.expectedVersion,
      },
      fallback
    )
    if (envelope.ok === true) {
      if (typeof envelope.vendor_id === 'string' && typeof envelope.version === 'number') {
        return { ok: true, vendorId: envelope.vendor_id, version: envelope.version }
      }
      throw new UserFacingError(fallback)
    }
    return refusal(envelope, fallback)
  },

  async createBill(input: {
    vendorId: string
    jobId: string | null
    billNo: string
    billDate: string
    amountPaise: number
    notes: string
    idempotencyKey: string
  }): Promise<CreateBillResult> {
    const fallback = 'Failed to save bill'
    const envelope = await callRpc(
      'agency_vendor_bill_create',
      {
        p_vendor_id: input.vendorId,
        p_job_id: input.jobId,
        p_bill_no: input.billNo,
        p_bill_date: input.billDate,
        p_amount_paise: input.amountPaise,
        p_notes: input.notes.trim() === '' ? null : input.notes.trim(),
        p_idempotency_key: input.idempotencyKey,
      },
      fallback
    )
    if (envelope.ok === true) {
      if (typeof envelope.bill_id === 'string') return { ok: true, billId: envelope.bill_id, replay: envelope.replay === true }
      throw new UserFacingError(fallback)
    }
    return refusal(envelope, fallback)
  },

  async cancelBill(billId: string): Promise<CancelBillResult> {
    const fallback = 'Failed to cancel bill'
    const envelope = await callRpc('agency_vendor_bill_cancel', { p_bill_id: billId }, fallback)
    if (envelope.ok === true) {
      if (typeof envelope.bill_id === 'string') return { ok: true, billId: envelope.bill_id, replay: envelope.replay === true }
      throw new UserFacingError(fallback)
    }
    return refusal(envelope, fallback)
  },

  async recordPayment(input: {
    billId: string
    amountPaise: number
    paidOn: string
    mode: PaymentMode
    reference: string
    idempotencyKey: string
  }): Promise<RecordPaymentResult> {
    const fallback = 'Failed to record payment'
    const envelope = await callRpc(
      'agency_vendor_payment_record',
      {
        p_bill_id: input.billId,
        p_amount_paise: input.amountPaise,
        p_paid_on: input.paidOn,
        p_mode: input.mode,
        p_reference: input.reference.trim() === '' ? null : input.reference.trim(),
        p_idempotency_key: input.idempotencyKey,
      },
      fallback
    )
    if (envelope.ok === true) {
      const status = envelope.bill_status
      if (typeof envelope.payment_id === 'string' && (status === 'open' || status === 'part_paid' || status === 'paid') && num(envelope.balance_paise) !== undefined) {
        return {
          ok: true,
          paymentId: envelope.payment_id,
          billStatus: status,
          balancePaise: num(envelope.balance_paise) as number,
          replay: envelope.replay === true,
        }
      }
      throw new UserFacingError(fallback)
    }
    return refusal(envelope, fallback)
  },

  async giveAdvance(input: {
    driverId: string
    amountPaise: number
    givenOn: string
    reason: string
    idempotencyKey: string
  }): Promise<GiveAdvanceResult> {
    const fallback = 'Failed to record advance'
    const envelope = await callRpc(
      'agency_driver_advance_give',
      {
        p_driver_id: input.driverId,
        p_amount_paise: input.amountPaise,
        p_given_on: input.givenOn,
        p_reason: input.reason.trim() === '' ? null : input.reason.trim(),
        p_idempotency_key: input.idempotencyKey,
      },
      fallback
    )
    if (envelope.ok === true) {
      if (typeof envelope.advance_id === 'string') return { ok: true, advanceId: envelope.advance_id, replay: envelope.replay === true }
      throw new UserFacingError(fallback)
    }
    return refusal(envelope, fallback)
  },

  async recoverAdvance(input: {
    advanceId: string
    amountPaise: number
    recoveredOn: string
    note: string
    idempotencyKey: string
  }): Promise<RecoverAdvanceResult> {
    const fallback = 'Failed to record recovery'
    const envelope = await callRpc(
      'agency_driver_advance_recover',
      {
        p_advance_id: input.advanceId,
        p_amount_paise: input.amountPaise,
        p_recovered_on: input.recoveredOn,
        p_note: input.note.trim() === '' ? null : input.note.trim(),
        p_idempotency_key: input.idempotencyKey,
      },
      fallback
    )
    if (envelope.ok === true) {
      const status = envelope.advance_status
      if (typeof envelope.recovery_id === 'string' && (status === 'open' || status === 'recovered') && num(envelope.outstanding_paise) !== undefined) {
        return {
          ok: true,
          recoveryId: envelope.recovery_id,
          advanceStatus: status,
          outstandingPaise: num(envelope.outstanding_paise) as number,
          replay: envelope.replay === true,
        }
      }
      throw new UserFacingError(fallback)
    }
    return refusal(envelope, fallback)
  },

  async cancelAdvance(advanceId: string): Promise<CancelAdvanceResult> {
    const fallback = 'Failed to cancel advance'
    const envelope = await callRpc('agency_driver_advance_cancel', { p_advance_id: advanceId }, fallback)
    if (envelope.ok === true) {
      if (typeof envelope.advance_id === 'string') return { ok: true, advanceId: envelope.advance_id, replay: envelope.replay === true }
      throw new UserFacingError(fallback)
    }
    return refusal(envelope, fallback)
  },

  /** Reverses a wrongly recorded vendor payment (MONEY-4): a contra row with the reason; the original stays. */
  async reversePayment(input: { paymentId: string; reason: string; idempotencyKey: string }): Promise<ReversePaymentResult> {
    const fallback = 'Failed to reverse payment'
    const envelope = await callRpc(
      'agency_vendor_payment_reverse',
      { p_payment_id: input.paymentId, p_reason: input.reason.trim(), p_idempotency_key: input.idempotencyKey },
      fallback
    )
    if (envelope.ok === true) {
      const status = envelope.bill_status
      if (typeof envelope.payment_id === 'string' && (status === 'open' || status === 'part_paid' || status === 'paid') && num(envelope.balance_paise) !== undefined) {
        return {
          ok: true,
          paymentId: envelope.payment_id,
          billStatus: status,
          balancePaise: num(envelope.balance_paise) as number,
          replay: envelope.replay === true,
        }
      }
      throw new UserFacingError(fallback)
    }
    return refusal(envelope, fallback)
  },

  /** Reverses a wrongly recorded advance recovery (MONEY-4): a contra row with the reason; the original stays. */
  async reverseRecovery(input: { recoveryId: string; reason: string; idempotencyKey: string }): Promise<ReverseRecoveryResult> {
    const fallback = 'Failed to reverse recovery'
    const envelope = await callRpc(
      'agency_driver_advance_recovery_reverse',
      { p_recovery_id: input.recoveryId, p_reason: input.reason.trim(), p_idempotency_key: input.idempotencyKey },
      fallback
    )
    if (envelope.ok === true) {
      const status = envelope.advance_status
      if (typeof envelope.recovery_id === 'string' && (status === 'open' || status === 'recovered') && num(envelope.outstanding_paise) !== undefined) {
        return {
          ok: true,
          recoveryId: envelope.recovery_id,
          advanceStatus: status,
          outstandingPaise: num(envelope.outstanding_paise) as number,
          replay: envelope.replay === true,
        }
      }
      throw new UserFacingError(fallback)
    }
    return refusal(envelope, fallback)
  },
}
