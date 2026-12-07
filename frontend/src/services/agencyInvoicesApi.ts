import { supabase } from '../lib/supabase'
import { UserFacingError, portalDenialMessage } from '../utils/userFacingError'
import { throwIfSubscriptionError } from '../lib/subscriptionGuard'
import type { GstTreatment } from '../lib/gstFreight'
import { STATE_CODE_PATTERN } from '../lib/invoiceMoney'

/**
 * Agency freight invoices (TO-148, RECORD-ONLY): reads over RLS and the three
 * SECURITY DEFINER commands agency_invoice_issue / agency_invoice_record_payment /
 * agency_invoice_cancel of 20261021000000_agency_invoices.sql. The platform never
 * holds freight money; the server recomputes every total and is the authority.
 *
 * Result contract (same as agencyOrdersApi): a business refusal is a typed
 * RESULT, never an exception; controlled database exceptions surface an
 * approved plain message; anything else collapses to the caller's fallback.
 * supabase.rpc / supabase.from are always called as client methods.
 */

export type InvoiceStatus = 'issued' | 'partly_paid' | 'paid' | 'cancelled'
export type PaymentMethod = 'upi' | 'bank' | 'cash' | 'cheque'

export interface InvoiceClient {
    id: string
    client_name: string
    status: string
    /** Net payment terms in days; null when the client has none recorded. */
    payment_terms_days: number | null
    /** The client's GSTIN. Null when the consignee is not GST-registered: no GST goes on its lines. */
    client_gstin: string | null
}

export interface InvoiceRow {
    id: string
    client_id: string
    invoice_number: string
    status: InvoiceStatus
    supplier_state_code: string
    place_of_supply_state_code: string
    gst_rate_pct: number
    reverse_charge: boolean
    subtotal_paise: number
    cgst_paise: number
    sgst_paise: number
    igst_paise: number
    round_off_paise: number
    total_paise: number
    /** Settled amount: cash received plus TDS deducted by the customer. The balance is total_paise minus this. */
    paid_paise: number
    /** Total TDS the customer deducted on this invoice (the sum of its payments' TDS). Zero when none. */
    tds_paise: number
    version: number
    cancelled_reason: string | null
    /** The consignment (GR) this invoice bills; null for a free-form invoice. */
    consignment_id: string | null
    /** GST treatment stamped at issue (issue #71). Null for invoices issued before the treatment was confirmable. */
    gst_treatment: GstTreatment | null
    /** Set when the caller asked for other GST values than the server derived; the derived values are stored. */
    gst_client_override: { rate_pct: number; reverse_charge: boolean } | null
    /** SAC code stamped at issue. */
    sac_code: string | null
    /** The agency's GSTIN as it stood at issue. */
    supplier_gstin: string | null
    /**
     * The client's GSTIN as it stood at issue (issue #92). Read it through invoiceRecipientGstin: when
     * recipient_gstin_recorded is true, null means the client had no GSTIN at issue; when it is false (an invoice
     * issued before the snapshot existed) the helper falls back to the client's current GSTIN.
     */
    recipient_gstin: string | null
    /** True when recipient_gstin was snapshotted at issue (every invoice issued from 20261209010000 on). */
    recipient_gstin_recorded: boolean
    /**
     * The agency's legal name and address as they stood at issue (MONEY-5 review, 20261211045000). Null on invoices
     * issued before that; read them through invoiceSupplier, which falls back to the current settings then.
     */
    supplier_legal_name?: string | null
    supplier_address?: string | null
    created_at: string
}

export interface ConsignmentNumber {
    consignmentId: string
    grNumber: string
}

/** The agency's GST treatment and identity, read by the owner or finance scope (issue #71). */
export interface GstSettings {
    legalName: string
    gstin: string | null
    state: string | null
    treatment: GstTreatment
    sacCode: string
    confirmed: boolean
    confirmedAt: string | null
    /** The agency's stored business address (address, city, pincode) for the printed invoice; null when none. */
    address: string | null
}

export interface GstConfirmInput {
    treatment: GstTreatment
    sacCode: string
}

export interface GstConfirmed {
    treatment: GstTreatment
    sacCode: string
    confirmedAt: string
}

export interface InvoiceLineRow {
    id: string
    invoice_id: string
    line_no: number
    description: string
    quantity: number
    rate_paise: number
    amount_paise: number
}

export interface InvoicePaymentRow {
    id: string
    invoice_id: string
    amount_paise: number
    /** TDS the customer deducted on this receipt. Zero when none. */
    tds_paise: number
    method: PaymentMethod
    reference: string | null
    received_on: string
    created_at: string
    /** Set on a reversal row (MONEY-4): the receipt this row cancels out. Its amounts are negative. */
    reverses_payment_id: string | null
    /** Why the receipt was reversed. Set only on a reversal row. */
    reversal_reason: string | null
}

/** MONEY-14: one cash-on-delivery receipt taken from the consignee of a to-pay GR (record-only ledger). */
export interface CodCollectionRow {
    id: string
    amount_paise: number
    mode: 'cash' | 'upi'
    collected_on: string
    deposit_id: string | null
}

export interface InvoiceDetail {
    lines: InvoiceLineRow[]
    payments: InvoicePaymentRow[]
    /** The client's active bill-to address, read only when the client id is given; null when none is recorded. */
    billTo?: string | null
}

export interface IssueLineInput {
    description: string
    quantity: number
    ratePaise: number
}

export interface IssueInput {
    clientId: string
    lines: IssueLineInput[]
    supplierState: string
    placeOfSupplyState: string
    /** The page sends the values derived from the confirmed treatment. The server derives its own and overrides any difference. */
    gstRatePct: number
    reverseCharge: boolean
    roundOff: boolean
    idempotencyKey: string
    /** Optional: the consignment this invoice bills. At most one live invoice per consignment. */
    consignmentId?: string | null
}

export interface PaymentInput {
    invoiceId: string
    /** Cash received, in paise (greater than zero). */
    amountPaise: number
    method: PaymentMethod
    reference: string
    receivedOn: string
    expectedVersion: number
    idempotencyKey: string
    /** Optional TDS the customer deducted, in paise (zero or more). Omitted means zero. */
    tdsPaise?: number
}

export interface LineProblem {
    index: number
    message: string
}

export type IssueErrorCode =
    | 'gst_treatment_not_confirmed'
    | 'gstin_required_for_forward_charge'
    | 'idempotency_key_required'
    | 'idempotency_key_reused'
    | 'no_lines'
    | 'too_many_lines'
    | 'invalid_gst_rate'
    | 'invalid_state_code'
    | 'supplier_state_mismatch'
    | 'place_of_supply_mismatch'
    | 'client_not_found'
    | 'consignment_not_found'
    | 'consignment_already_invoiced'
    | 'invalid_line'
    | 'invalid_total'
    | 'unknown'

export type PaymentErrorCode =
    | 'not_found'
    | 'idempotency_key_required'
    | 'idempotency_key_reused'
    | 'invoice_cancelled'
    | 'invalid_amount'
    | 'invalid_method'
    | 'invalid_date'
    | 'future_date'
    | 'version_conflict'
    | 'overpayment'
    | 'invalid_tds'
    | 'tds_exceeds_balance'
    | 'invalid_reference'
    | 'unknown'

export type ReverseErrorCode =
    | 'not_found'
    | 'idempotency_key_required'
    | 'idempotency_key_reused'
    | 'reason_required'
    | 'reason_too_long'
    | 'cannot_reverse_reversal'
    | 'already_reversed'
    | 'invoice_cancelled'
    | 'version_conflict'
    | 'unknown'

export type CancelErrorCode =
    | 'not_found'
    | 'already_cancelled'
    | 'reason_required'
    | 'version_conflict'
    | 'has_payments'
    | 'unknown'

/**
 * The GST the server applied to a newly issued invoice (issue #71 follow-up). The server derives it from the agency's
 * confirmed treatment and the client's GSTIN. `overridden` is true when the request asked for other values.
 * Null on a replay, where the server does not restate it.
 */
export interface IssueGst {
    ratePct: number
    reverseCharge: boolean
    overridden: boolean
}

export type IssueResult =
    | { ok: true; invoiceId: string; invoiceNumber: string; replay: boolean; gst: IssueGst | null }
    | {
          ok: false
          error: IssueErrorCode
          message: string
          problems: LineProblem[]
          /** Set with consignment_already_invoiced: the invoice that already bills the consignment. */
          invoiceId?: string
          invoiceNumber?: string
      }

export type PaymentResult =
    | { ok: true; paidPaise: number; status: InvoiceStatus; version: number; replay: boolean }
    | { ok: false; error: PaymentErrorCode; message: string; currentVersion?: number; outstandingPaise?: number }

export type ReverseResult =
    | { ok: true; paidPaise: number; status: InvoiceStatus; version: number; replay: boolean }
    | { ok: false; error: ReverseErrorCode; message: string; currentVersion?: number }

export type CancelResult =
    | { ok: true; version: number }
    | { ok: false; error: CancelErrorCode; message: string; currentVersion?: number }

export const ISSUE_ERROR_MESSAGES: Readonly<Record<Exclude<IssueErrorCode, 'unknown'>, string>> = Object.freeze({
    gst_treatment_not_confirmed:
        'Confirm your GST treatment before issuing an invoice. Nothing was saved. Your entries are still on this screen.',
    gstin_required_for_forward_charge:
        'Your agency has no GSTIN, so it cannot charge GST. Change the GST treatment to reverse charge, or add your GSTIN. Nothing was saved.',
    idempotency_key_required: 'This request could not be identified. Reload the page and try again.',
    idempotency_key_reused: 'This request was already used for a different invoice. Review the form and issue it again.',
    no_lines: 'Add at least one line item before issuing the invoice.',
    too_many_lines: 'An invoice can have at most 100 lines. Split it into two invoices.',
    invalid_gst_rate: 'Choose a GST rate of 0, 5, 12 or 18 percent.',
    invalid_state_code: 'Enter two-digit state codes (01 to 38) for the supplier and the place of supply.',
    supplier_state_mismatch: 'The supplier state must match the state in your GSTIN. Nothing was saved.',
    place_of_supply_mismatch: 'The place of supply must match the state in the client GSTIN. Nothing was saved.',
    client_not_found: 'This client could not be found. Reload the page and choose the client again.',
    consignment_not_found: 'This consignment could not be found. Reload the page and choose it again.',
    consignment_already_invoiced: 'This consignment already has an invoice. Open it instead of issuing another.',
    invalid_line: 'Some line items were rejected. Fix them and issue the invoice again. Nothing was saved.',
    invalid_total: 'The invoice total must be more than zero.',
})

export const PAYMENT_ERROR_MESSAGES: Readonly<Record<Exclude<PaymentErrorCode, 'unknown'>, string>> = Object.freeze({
    not_found: 'This invoice could not be found. Reload the page.',
    idempotency_key_required: 'This request could not be identified. Reload the page and try again.',
    idempotency_key_reused: 'This request was already used for a different payment. Check the form and record it again.',
    invoice_cancelled: 'This invoice is cancelled, so payments cannot be recorded.',
    invalid_amount: 'Enter an amount greater than zero.',
    invalid_method: 'Choose how the money was received: UPI, bank, cash or cheque.',
    invalid_date: 'Enter the date the money was received.',
    future_date: 'The received date cannot be in the future.',
    version_conflict: 'This invoice changed since you opened it. Reload to continue.',
    overpayment: 'This amount is more than the outstanding balance. Cash and TDS together cannot exceed it.',
    invalid_tds: 'Enter the TDS as rupees and paise, zero or more.',
    tds_exceeds_balance: 'The TDS is more than the outstanding balance.',
    invalid_reference: 'The reference can be at most 100 characters.',
})

export const REVERSE_ERROR_MESSAGES: Readonly<Record<Exclude<ReverseErrorCode, 'unknown'>, string>> = Object.freeze({
    not_found: 'This payment could not be found. Reload the page.',
    idempotency_key_required: 'This request could not be identified. Reload the page and try again.',
    idempotency_key_reused: 'This request was already used for a different reversal. Reload the page and try again.',
    reason_required: 'Enter a reason for the reversal.',
    reason_too_long: 'The reason can be at most 300 characters.',
    cannot_reverse_reversal: 'A reversal cannot be reversed. Record the payment again instead.',
    already_reversed: 'This payment is already reversed.',
    invoice_cancelled: 'This invoice is cancelled, so its payments cannot be changed.',
    version_conflict: 'This invoice changed since you opened it. Reload to continue.',
})

export const CANCEL_ERROR_MESSAGES: Readonly<Record<Exclude<CancelErrorCode, 'unknown'>, string>> = Object.freeze({
    not_found: 'This invoice could not be found. Reload the page.',
    already_cancelled: 'This invoice is already cancelled.',
    reason_required: 'Enter a reason for cancelling (up to 300 characters).',
    version_conflict: 'This invoice changed since you opened it. Reload to continue.',
    has_payments: 'This invoice has payments that are not reversed, so it cannot be cancelled.',
})

export type GstConfirmErrorCode = 'invalid_treatment' | 'invalid_sac_code' | 'gstin_required_for_forward_charge' | 'unknown'

export type GstConfirmResult = { ok: true; confirmed: GstConfirmed } | { ok: false; error: GstConfirmErrorCode; message: string }

export const GST_CONFIRM_ERROR_MESSAGES: Readonly<Record<Exclude<GstConfirmErrorCode, 'unknown'>, string>> = Object.freeze({
    invalid_treatment: 'Choose one of the three GST treatments.',
    invalid_sac_code: 'The SAC code must be 4 to 8 digits.',
    gstin_required_for_forward_charge: 'Only a GST-registered agency can charge GST itself. Add your GSTIN first, or choose reverse charge.',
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

/**
 * Commands guarded server-side by agency_subscription_assert (rulings B 1). Only these map
 * SB001-SB004 to a typed subscription error; commands that must stay open never do.
 */
const SUBSCRIPTION_GUARDED: ReadonlySet<string> = new Set([
    'agency_invoice_issue',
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

function pick<T extends string>(raw: unknown, allowed: readonly T[]): T | null {
    return typeof raw === 'string' && (allowed as readonly string[]).includes(raw) ? (raw as T) : null
}

const ISSUE_CODES = Object.keys(ISSUE_ERROR_MESSAGES) as Exclude<IssueErrorCode, 'unknown'>[]

/** MONEY-2: a state mismatch names the GSTIN state the server expects, when it sent a valid code. */
function issueRefusalMessage(code: Exclude<IssueErrorCode, 'unknown'>, expectedState: unknown): string {
    const expected = typeof expectedState === 'string' && STATE_CODE_PATTERN.test(expectedState) ? expectedState : null
    if (expected && code === 'supplier_state_mismatch') {
        return `The supplier state must be ${expected}, the state in your GSTIN. Nothing was saved.`
    }
    if (expected && code === 'place_of_supply_mismatch') {
        return `The place of supply must be ${expected}, the state in the client GSTIN. Nothing was saved.`
    }
    return ISSUE_ERROR_MESSAGES[code]
}
const PAYMENT_CODES = Object.keys(PAYMENT_ERROR_MESSAGES) as Exclude<PaymentErrorCode, 'unknown'>[]
const CANCEL_CODES = Object.keys(CANCEL_ERROR_MESSAGES) as Exclude<CancelErrorCode, 'unknown'>[]
const REVERSE_CODES = Object.keys(REVERSE_ERROR_MESSAGES) as Exclude<ReverseErrorCode, 'unknown'>[]
const STATUSES: readonly InvoiceStatus[] = ['issued', 'partly_paid', 'paid', 'cancelled']

function toProblems(raw: unknown): LineProblem[] {
    if (!Array.isArray(raw)) return []
    const out: LineProblem[] = []
    for (const item of raw) {
        if (item && typeof item === 'object') {
            const { index, message } = item as { index?: unknown; message?: unknown }
            if (typeof index === 'number' && typeof message === 'string') out.push({ index, message })
        }
    }
    return out
}

type Orderable = {
    order: (col: string, opts: { ascending: boolean }) => Promise<{ data: unknown; error: unknown }>
}

async function readOrdered<T>(
    table: string,
    columns: string,
    fallback: string,
    orderBy: string,
    ascending: boolean,
    filter?: (query: unknown) => unknown
): Promise<T[]> {
    const client = supabase as unknown as { from: (name: string) => { select: (cols: string) => unknown } }
    let query = client.from(table).select(columns)
    if (filter) query = filter(query)
    const { data, error } = await (query as Orderable).order(orderBy, { ascending })
    if (error) throw new UserFacingError(fallback)
    return (data ?? []) as T[]
}

const PAGE_SIZE = 1000
type PagedChain = {
    order: (col: string, opts: { ascending: boolean }) => PagedChain
    range: (from: number, to: number) => Promise<{ data: unknown; error: unknown }>
}

/**
 * Every invoice row in PAGE_SIZE slices, so the backend's per-response cap cannot silently drop
 * older invoices from a total. The sort ends with id so rows sharing a timestamp cannot repeat
 * or drop between pages.
 */
async function readAllPages<T>(table: string, columns: string, fallback: string, orderBy: string, ascending: boolean): Promise<T[]> {
    const client = supabase as unknown as { from: (name: string) => { select: (cols: string) => unknown } }
    const rows: T[] = []
    for (let offset = 0; ; offset += PAGE_SIZE) {
        const query = (client.from(table).select(columns) as PagedChain).order(orderBy, { ascending }).order('id', { ascending: true })
        const { data, error } = await query.range(offset, offset + PAGE_SIZE - 1)
        if (error) throw new UserFacingError(portalDenialMessage(error) ?? fallback)
        const page = (data ?? []) as T[]
        rows.push(...page)
        if (page.length < PAGE_SIZE) return rows
    }
}

const eq = (column: string, value: string) => (q: unknown) =>
    (q as { eq: (c: string, v: string) => unknown }).eq(column, value)

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

/**
 * One address line from stored parts, e.g. ['12 Ring Road', ['Pune', '411001']] -> '12 Ring Road, Pune 411001'.
 * A nested array is joined with spaces. Null when every part is blank: an address is never invented.
 */
function joinAddress(parts: (unknown | unknown[])[]): string | null {
    const text = parts
        .map((p) => (Array.isArray(p) ? p.map(str).filter(Boolean).join(' ') : str(p)))
        .filter(Boolean)
        .join(', ')
    return text === '' ? null : text
}

interface SiteAddressRow { site_kind: string; status: string; address_line: string; city: string; state: string; pincode: string }
const SITE_ADDRESS_COLUMNS = 'site_kind,status,address_line,city,state,pincode,created_at'

/** The client's first active bill-to site as one line (MONEY-5 print). A failed read is null, never an error. */
async function readBillTo(clientId: string): Promise<string | null> {
    try {
        const sites = await readOrdered<SiteAddressRow>(
            'agency_client_sites', SITE_ADDRESS_COLUMNS, 'Failed to load the client address', 'created_at', true, eq('agreement_id', clientId)
        )
        const site = sites.find((x) => x.site_kind === 'bill_to' && x.status === 'active')
        return site ? joinAddress([site.address_line, site.city, [site.state, site.pincode]]) : null
    } catch {
        return null
    }
}

/** A delivered or receipt-confirmed GR, with the client it bills to (for the invoice shortcut). */
export interface InvoiceableGr {
    consignmentId: string
    grNumber: string
    status: 'delivered' | 'receipt_confirmed'
    clientId: string
}

interface GrRow { id: string; order_id: string; gr_number: string; status: string }
interface GrOrderClient { id: string; agreement_id: string }

const GR_COLUMNS = 'id,order_id,gr_number,status'
const GR_ORDER_COLUMNS = 'id,agreement_id'
const INVOICEABLE_STATUSES: readonly string[] = ['delivered', 'receipt_confirmed']

const CLIENT_COLUMNS = 'id,client_name,status,payment_terms_days,created_at,client_gstin'
const INVOICE_COLUMNS =
    'id,client_id,invoice_number,status,supplier_state_code,place_of_supply_state_code,gst_rate_pct,reverse_charge,subtotal_paise,cgst_paise,sgst_paise,igst_paise,round_off_paise,total_paise,paid_paise,version,cancelled_reason,consignment_id,gst_treatment,sac_code,supplier_gstin,recipient_gstin,recipient_gstin_recorded,gst_client_override,tds_paise,supplier_legal_name,supplier_address,created_at'
const GST_TREATMENT_VALUES: readonly GstTreatment[] = ['rcm_5', 'forward_5_no_itc', 'forward_18_itc']
const GST_CONFIRM_CODES = Object.keys(GST_CONFIRM_ERROR_MESSAGES) as Exclude<GstConfirmErrorCode, 'unknown'>[]
const LINE_COLUMNS = 'id,invoice_id,line_no,description,quantity,rate_paise,amount_paise'
const COD_COLUMNS = 'id,amount_paise,mode,collected_on,deposit_id'
const PAYMENT_COLUMNS = 'id,invoice_id,amount_paise,tds_paise,method,reference,received_on,created_at,reverses_payment_id,reversal_reason'

export const agencyInvoicesApi = {
    /** The agency's GST treatment and GSTIN (owner or finance scope). Throws the fallback when it cannot be read. */
    async getGstSettings(): Promise<GstSettings> {
        const fallback = 'Failed to load the GST treatment'
        const envelope = await callRpc('agency_gst_treatment_read', {}, fallback)
        const treatment = pick(envelope.gst_treatment, GST_TREATMENT_VALUES)
        if (envelope.ok !== true || typeof envelope.legal_name !== 'string' || !treatment || typeof envelope.sac_code !== 'string') {
            throw new UserFacingError(fallback)
        }
        return {
            legalName: envelope.legal_name,
            gstin: typeof envelope.gstin === 'string' ? envelope.gstin : null,
            state: typeof envelope.state === 'string' ? envelope.state : null,
            treatment,
            sacCode: envelope.sac_code,
            confirmed: envelope.confirmed === true,
            confirmedAt: typeof envelope.confirmed_at === 'string' ? envelope.confirmed_at : null,
            address: joinAddress([envelope.address, [envelope.city, envelope.pincode]]),
        }
    },

    /** Records the one-time GST treatment acknowledgement (user and time are stamped on the server). */
    async confirmGstTreatment(input: GstConfirmInput): Promise<GstConfirmResult> {
        const fallback = 'Failed to save the GST treatment'
        const envelope = await callRpc(
            'agency_gst_treatment_confirm',
            { p_treatment: input.treatment, p_sac_code: input.sacCode },
            fallback
        )
        if (envelope.ok === true) {
            const treatment = pick(envelope.gst_treatment, GST_TREATMENT_VALUES)
            if (treatment && typeof envelope.sac_code === 'string' && typeof envelope.confirmed_at === 'string') {
                return { ok: true, confirmed: { treatment, sacCode: envelope.sac_code, confirmedAt: envelope.confirmed_at } }
            }
            throw new UserFacingError(fallback)
        }
        const code = pick(envelope.error, GST_CONFIRM_CODES)
        return {
            ok: false,
            error: code ?? 'unknown',
            message: code ? GST_CONFIRM_ERROR_MESSAGES[code] : fallback,
        }
    },

    /** Consignment note numbers, so an invoice can show the GR it bills. */
    async listConsignmentNumbers(): Promise<ConsignmentNumber[]> {
        const rows = await readAllPages<{ id: string; gr_number: string }>(
            'agency_consignments', 'id,gr_number', 'Failed to load consignment notes', 'created_at', false
        )
        return rows.map((r) => ({ consignmentId: r.id, grNumber: r.gr_number }))
    },

    listClients: () =>
        readOrdered<InvoiceClient>('agency_client_agreements', CLIENT_COLUMNS, 'Failed to load clients', 'created_at', false),

    listInvoices: () => readAllPages<InvoiceRow>('agency_invoices', INVOICE_COLUMNS, 'Failed to load invoices', 'created_at', false),

    /**
     * Delivered or receipt-confirmed GRs and the client each one bills to (its order's
     * agreement). Two flat reads joined by id here; GRs whose order cannot be read are left out.
     * Both reads are paged (MONEY-19), so the backend's per-response row cap cannot drop older GRs.
     */
    async listInvoiceableGrs(): Promise<InvoiceableGr[]> {
        const [grs, orders] = await Promise.all([
            readAllPages<GrRow>('agency_consignments', GR_COLUMNS, 'Failed to load GRs', 'created_at', false),
            readAllPages<GrOrderClient>('agency_orders', GR_ORDER_COLUMNS, 'Failed to load GRs', 'created_at', false),
        ])
        const clientByOrder = new Map(orders.map((o) => [o.id, o.agreement_id]))
        const out: InvoiceableGr[] = []
        for (const gr of grs) {
            const clientId = clientByOrder.get(gr.order_id)
            if (!clientId || !INVOICEABLE_STATUSES.includes(gr.status)) continue
            out.push({
                consignmentId: gr.id,
                grNumber: gr.gr_number,
                status: gr.status as InvoiceableGr['status'],
                clientId,
            })
        }
        return out
    },

    /**
     * MONEY-14: the COD receipts recorded against the GR an invoice bills, oldest first, so finance can see the cash
     * already collected for a to-pay consignment and record it once as an invoice payment.
     */
    listCodCollections: (consignmentId: string) =>
        readOrdered<CodCollectionRow>(
            'agency_consignment_collections', COD_COLUMNS, 'Failed to load COD collections', 'collected_on', true, eq('consignment_id', consignmentId)
        ),

    async getInvoiceDetail(invoiceId: string, clientId?: string): Promise<InvoiceDetail> {
        const billTo = clientId ? readBillTo(clientId) : null
        const [lines, payments] = await Promise.all([
            readOrdered<InvoiceLineRow>(
                'agency_invoice_lines', LINE_COLUMNS, 'Failed to load invoice lines', 'line_no', true, eq('invoice_id', invoiceId)
            ),
            readOrdered<InvoicePaymentRow>(
                'agency_invoice_payments', PAYMENT_COLUMNS, 'Failed to load payments', 'created_at', false, eq('invoice_id', invoiceId)
            ),
        ])
        return billTo ? { lines, payments, billTo: await billTo } : { lines, payments }
    },

    async issueInvoice(input: IssueInput): Promise<IssueResult> {
        const fallback = 'Failed to issue invoice'
        const envelope = await callRpc(
            'agency_invoice_issue',
            {
                ...(input.consignmentId ? { p_consignment_id: input.consignmentId } : {}),
                p_client_id: input.clientId,
                p_lines: input.lines.map((l) => ({
                    description: l.description,
                    quantity: l.quantity,
                    rate_paise: l.ratePaise,
                })),
                p_supplier_state: input.supplierState,
                p_place_of_supply_state: input.placeOfSupplyState,
                p_gst_rate_pct: input.gstRatePct,
                p_reverse_charge: input.reverseCharge,
                p_round_off: input.roundOff,
                p_idempotency_key: input.idempotencyKey,
            },
            fallback
        )
        if (envelope.ok === true) {
            if (typeof envelope.invoice_id === 'string' && typeof envelope.invoice_number === 'string') {
                const gst: IssueGst | null =
                    typeof envelope.gst_rate_pct === 'number' && typeof envelope.reverse_charge === 'boolean'
                        ? { ratePct: envelope.gst_rate_pct, reverseCharge: envelope.reverse_charge, overridden: envelope.gst_overridden === true }
                        : null
                return {
                    ok: true,
                    invoiceId: envelope.invoice_id,
                    invoiceNumber: envelope.invoice_number,
                    replay: envelope.replay === true,
                    gst,
                }
            }
            throw new UserFacingError(fallback)
        }
        const code = pick(envelope.error, ISSUE_CODES)
        return {
            ok: false,
            error: code ?? 'unknown',
            message: code ? issueRefusalMessage(code, envelope.expected_state) : fallback,
            problems: code === 'invalid_line' ? toProblems(envelope.problems) : [],
            ...(code === 'consignment_already_invoiced' && typeof envelope.invoice_id === 'string'
                ? {
                      invoiceId: envelope.invoice_id,
                      ...(typeof envelope.invoice_number === 'string' ? { invoiceNumber: envelope.invoice_number } : {}),
                  }
                : {}),
        }
    },

    async recordPayment(input: PaymentInput): Promise<PaymentResult> {
        const fallback = 'Failed to record payment'
        const envelope = await callRpc(
            'agency_invoice_record_payment',
            {
                p_invoice_id: input.invoiceId,
                p_amount_paise: input.amountPaise,
                p_method: input.method,
                p_reference: input.reference,
                p_received_on: input.receivedOn,
                p_expected_version: input.expectedVersion,
                p_idempotency_key: input.idempotencyKey,
                p_tds_paise: input.tdsPaise ?? 0,
            },
            fallback
        )
        if (envelope.ok === true) {
            const status = pick(envelope.status, STATUSES)
            if (typeof envelope.paid_paise === 'number' && typeof envelope.version === 'number' && status) {
                return { ok: true, paidPaise: envelope.paid_paise, status, version: envelope.version, replay: envelope.replay === true }
            }
            throw new UserFacingError(fallback)
        }
        const code = pick(envelope.error, PAYMENT_CODES)
        return {
            ok: false,
            error: code ?? 'unknown',
            message: code ? PAYMENT_ERROR_MESSAGES[code] : fallback,
            ...(typeof envelope.current_version === 'number' ? { currentVersion: envelope.current_version } : {}),
            ...(typeof envelope.outstanding_paise === 'number' ? { outstandingPaise: envelope.outstanding_paise } : {}),
        }
    },

    /**
     * Reverses a wrongly recorded receipt (MONEY-4). The server adds a contra row with the same amounts negated and
     * the reason; the original row stays. Finance scope only, like recording.
     */
    async reversePayment(input: { paymentId: string; expectedVersion: number; reason: string; idempotencyKey: string }): Promise<ReverseResult> {
        const fallback = 'Failed to reverse payment'
        const envelope = await callRpc(
            'agency_invoice_payment_reverse',
            {
                p_payment_id: input.paymentId,
                p_expected_version: input.expectedVersion,
                p_reason: input.reason.trim(),
                p_idempotency_key: input.idempotencyKey,
            },
            fallback
        )
        if (envelope.ok === true) {
            const status = pick(envelope.status, STATUSES)
            if (typeof envelope.paid_paise === 'number' && typeof envelope.version === 'number' && status) {
                return { ok: true, paidPaise: envelope.paid_paise, status, version: envelope.version, replay: envelope.replay === true }
            }
            throw new UserFacingError(fallback)
        }
        const code = pick(envelope.error, REVERSE_CODES)
        return {
            ok: false,
            error: code ?? 'unknown',
            message: code ? REVERSE_ERROR_MESSAGES[code] : fallback,
            ...(typeof envelope.current_version === 'number' ? { currentVersion: envelope.current_version } : {}),
        }
    },

    async cancelInvoice(invoiceId: string, expectedVersion: number, reason: string): Promise<CancelResult> {
        const fallback = 'Failed to cancel invoice'
        const envelope = await callRpc(
            'agency_invoice_cancel',
            { p_invoice_id: invoiceId, p_expected_version: expectedVersion, p_reason: reason },
            fallback
        )
        if (envelope.ok === true) {
            if (typeof envelope.version === 'number') return { ok: true, version: envelope.version }
            throw new UserFacingError(fallback)
        }
        const code = pick(envelope.error, CANCEL_CODES)
        return {
            ok: false,
            error: code ?? 'unknown',
            message: code ? CANCEL_ERROR_MESSAGES[code] : fallback,
            ...(typeof envelope.current_version === 'number' ? { currentVersion: envelope.current_version } : {}),
        }
    },
}
