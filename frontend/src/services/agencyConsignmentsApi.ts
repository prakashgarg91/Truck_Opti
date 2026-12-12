import { supabase } from '../lib/supabase'
import { UserFacingError } from '../utils/userFacingError'
import { throwIfSubscriptionError } from '../lib/subscriptionGuard'
import type { ProofEvent, ProofState } from '../lib/grLr'
import { publicWebOrigin } from '../lib/publicOrigin'
import { FIELD_PROBLEMS, type GoodsInvoice, type GoodsInvoiceField } from '../lib/goodsInvoices'
import { parseDeliveryProof, type DeliveryCondition, type DeliveryProof } from '../lib/deliveryProof'
import { parseGrPrint, type GrPrint } from '../lib/grPrint'
import { CARTON_FIELD_PROBLEMS, CARTON_FIELDS, parseCartonLine, parseCartonsRead, type CartonField, type CartonLine, type CartonsRead } from '../lib/cartons'

/**
 * Agency consignments / GR-LR (TO-146): reads over RLS plus the SECURITY DEFINER
 * commands agency_consignment_create / agency_consignment_event /
 * agency_consignment_qr of 20261019000000_agency_consignments.sql.
 *
 * Result contract (same as agencyOrdersApi): a business refusal is a typed
 * RESULT, never an exception; controlled database exceptions surface an
 * approved plain message; anything else collapses to the caller's fallback.
 * supabase.rpc / supabase.from are always called as client methods.
 */

export type OrderStatus = 'draft' | 'planned' | 'cancelled'

export interface OrderRow {
    id: string
    agreement_id: string
    client_order_ref: string
    status: OrderStatus
    version: number
    created_at: string
}

export interface ConsignmentRow {
    id: string
    order_id: string
    gr_number: string
    status: ProofState
    version: number
    created_at: string
    updated_at: string
    /** Freight terms and COD (20261208030000). Optional so older fixtures still type-check. */
    freight_terms?: string
    cod_amount_paise?: number
}

export interface ConsignmentEventRow {
    id: string
    consignment_id: string
    event: string
    from_status: string | null
    to_status: string
    note: string | null
    version_after: number | null
    created_at: string
}

export type ConsignmentErrorCode =
    | 'forbidden_scope'
    | 'key_too_long'
    | 'order_not_found'
    | 'order_cancelled'
    | 'consignment_exists'
    | 'idempotency_key_reused'
    | 'not_found'
    | 'unknown_event'
    | 'note_too_long'
    | 'version_conflict'
    | 'illegal_transition'
    | 'invoices_locked'
    | 'invalid_invoice'
    | 'duplicate_invoice'
    | 'duplicate_eway_bill'
    | 'too_many_invoices'
    | 'invalid_receiver'
    | 'invalid_condition'
    | 'note_required'
    | 'code_incorrect'
    | 'code_locked'
    | 'cartons_locked'
    | 'invalid_carton'
    | 'too_many_lines'
    | 'too_many_cartons'
    | 'invalid_phone'
    | 'consignee_name_too_long'
    | 'consignee_locked'
    | 'unknown'

export type CreateResult =
    | { ok: true; replay: boolean; consignmentId: string; grNumber: string; status: ProofState; version: number }
    | { ok: false; error: ConsignmentErrorCode; message: string }

export type EventResult =
    | { ok: true; replay: boolean; status: ProofState; version: number }
    | { ok: false; error: ConsignmentErrorCode; message: string; currentVersion?: number }

export type QrResult =
    | { ok: true; token: string }
    | { ok: false; error: ConsignmentErrorCode; message: string }

/** Goods invoices of every consignment the caller can read, and each consignment's goods revision. */
export interface GoodsInvoicesByConsignment {
    revisions: Map<string, number>
    invoices: Map<string, GoodsInvoice[]>
}

export type GoodsInvoicesReadResult =
    | { ok: true; revision: number; status: ProofState; invoices: GoodsInvoice[] }
    | { ok: false; error: ConsignmentErrorCode; message: string }

export type GoodsInvoicesResult =
    | { ok: true; revision: number; invoices: GoodsInvoice[] }
    | {
          ok: false
          error: ConsignmentErrorCode
          message: string
          currentRevision?: number
          index?: number
          field?: GoodsInvoiceField
      }

export type RecordDeliveryResult =
    | { ok: true; replay: boolean; status: ProofState; version: number; codeConfirmed: boolean }
    | { ok: false; error: ConsignmentErrorCode; message: string; currentVersion?: number; attemptsRemaining?: number }

export type DeliveryProofResult =
    | { ok: true; proof: DeliveryProof }
    | { ok: false; error: ConsignmentErrorCode; message: string }

export type GrPrintResult =
    | { ok: true; print: GrPrint }
    | { ok: false; error: ConsignmentErrorCode; message: string }

export type CartonsReadResult =
    | { ok: true; read: CartonsRead }
    | { ok: false; error: ConsignmentErrorCode; message: string }

export type CartonsSaveResult =
    | { ok: true; revision: number; lines: CartonLine[] }
    | { ok: false; error: ConsignmentErrorCode; message: string; currentRevision?: number; index?: number; field?: CartonField }

/**
 * Consignee of one LR (name and WhatsApp phone). The phone is E.164 when read back. Reads are
 * dispatcher, fleet manager or finance (never viewer); edits are dispatcher or fleet manager, and
 * only while the goods are not yet delivered (consignee_locked).
 */
export type ConsigneeReadResult =
    | { ok: true; name: string | null; phone: string | null }
    | { ok: false; error: ConsignmentErrorCode; message: string }

export type SetConsigneeResult =
    | { ok: true; version: number }
    | { ok: false; error: ConsignmentErrorCode; message: string; currentVersion?: number }

/** Token of the public tracking link /t/<token> (#70). Dispatcher, fleet manager or owner only. */
export type TrackingLinkResult =
    | { ok: true; token: string }
    | { ok: false; error: ConsignmentErrorCode; message: string }

const ERROR_MESSAGES: Readonly<Record<Exclude<ConsignmentErrorCode, 'unknown'>, string>> = Object.freeze({
    forbidden_scope: 'Your role does not allow this action. Ask the agency owner for dispatcher access.',
    key_too_long: 'This request could not be sent. Reload the page and try again.',
    order_not_found: 'This order could not be found. Reload to continue.',
    order_cancelled: 'This order was cancelled, so a GR cannot be created for it.',
    consignment_exists: 'A GR already exists for this order. Reload to see it.',
    idempotency_key_reused: 'This request was already used for something else. Try the action again.',
    not_found: 'This consignment could not be found. Reload to continue.',
    unknown_event: 'This update is not recognised. Reload the page and try again.',
    note_too_long: 'The note is too long. Keep it under 500 characters.',
    version_conflict: 'This consignment changed. Reload to continue.',
    illegal_transition: 'That update is not allowed at this stage of the delivery.',
    invoices_locked: 'Invoices are locked once the consignment is delivered.',
    invalid_invoice: 'One of the invoices is not filled in correctly.',
    duplicate_invoice: 'An invoice number is repeated on this LR.',
    duplicate_eway_bill: 'An e-way bill number is repeated on this LR.',
    too_many_invoices: 'An LR can carry up to 50 invoices.',
    invalid_receiver: 'Enter the name of the person who received the goods (up to 120 characters).',
    invalid_condition: 'Choose the condition of the goods.',
    note_required: 'Add a note saying what was damaged or short.',
    code_incorrect: 'That delivery code is wrong. Ask the receiver to read it again from their tracking page.',
    code_locked: 'Too many wrong codes. The code is locked for 15 minutes; you can still record the delivery without it.',
    cartons_locked: 'Cartons can only change before the truck leaves. Their labels are already on the boxes.',
    invalid_carton: 'One of the carton lines is not filled in correctly.',
    too_many_lines: 'An LR can have up to 50 carton lines.',
    too_many_cartons: 'An LR can have up to 2,000 cartons in all.',
    invalid_phone: 'Enter a valid Indian mobile number (10 digits), or a number with its country code.',
    consignee_name_too_long: 'The consignee name can be up to 120 characters.',
    consignee_locked: 'The consignee can only change until the goods are delivered.',
})

/** Controlled RAISE EXCEPTION texts; anything else is redacted to the fallback. */
const CONTROLLED_EXCEPTIONS: ReadonlySet<string> = new Set([
    'Agency approval is required.',
    'Your access scope does not allow this action.',
    'No agency profile found for this account.',
    'Multiple agency profiles found for this account.',
    'Sign-in is required.',
    'Idempotency key is required.',
])

const KNOWN_CODES: ReadonlySet<string> = new Set(Object.keys(ERROR_MESSAGES))
const PROOF_STATES: ReadonlySet<string> = new Set(['created', 'picked_up', 'in_transit', 'delivered', 'receipt_confirmed', 'disputed'])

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
    'agency_consignment_create',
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

function errorCode(envelope: Envelope): ConsignmentErrorCode {
    const raw = envelope.error
    return typeof raw === 'string' && KNOWN_CODES.has(raw) ? (raw as ConsignmentErrorCode) : 'unknown'
}

function refusal(envelope: Envelope, fallback: string): { ok: false; error: ConsignmentErrorCode; message: string } {
    const code = errorCode(envelope)
    return { ok: false, error: code, message: code === 'unknown' ? fallback : ERROR_MESSAGES[code] }
}

type Orderable = { order: (col: string, opts: { ascending: boolean }) => Promise<{ data: unknown; error: unknown }> }

async function readOrdered<T>(
    table: string,
    columns: string,
    fallback: string,
    filter?: (query: unknown) => unknown,
    order: { column: string; ascending: boolean } = { column: 'created_at', ascending: false }
): Promise<T[]> {
    const client = supabase as unknown as { from: (name: string) => { select: (cols: string) => unknown } }
    let query = client.from(table).select(columns)
    if (filter) query = filter(query)
    const { data, error } = await (query as Orderable).order(order.column, { ascending: order.ascending })
    if (error) throw new UserFacingError(fallback)
    return (data ?? []) as T[]
}

const PAGE_SIZE = 1000

type Pageable = {
    order: (col: string, opts: { ascending: boolean }) => Pageable
    range: (from: number, to: number) => Promise<{ data: unknown; error: unknown }>
}

/**
 * Every row of a table the caller can read, in pages of PAGE_SIZE, ordered by the given columns
 * (which must make the order total) so no row is skipped or repeated between pages.
 */
async function readAllPages<T>(table: string, columns: string, orderBy: string[], fallback: string): Promise<T[]> {
    const client = supabase as unknown as { from: (name: string) => { select: (cols: string) => Pageable } }
    const all: T[] = []
    for (let from = 0; ; from += PAGE_SIZE) {
        let query = client.from(table).select(columns)
        for (const column of orderBy) query = query.order(column, { ascending: true })
        const { data, error } = await query.range(from, from + PAGE_SIZE - 1)
        if (error || !Array.isArray(data)) throw new UserFacingError(fallback)
        all.push(...(data as T[]))
        if (data.length < PAGE_SIZE) return all
    }
}

/** Client and site labels for one order, joined client-side (flat reads only). */
export interface OrderRoute {
    orderId: string
    clientName: string | null
    pickupLabels: string[]
    dropLabels: string[]
}

interface AgreementName { id: string; client_name: string }
interface SiteLabel { id: string; label: string }
interface OrderLineSites { order_id: string; pickup_site_id: string | null; drop_site_id: string | null }
interface OrderClient { id: string; agreement_id: string }

const eq = (column: string, value: string) => (q: unknown) =>
    (q as { eq: (c: string, v: string) => unknown }).eq(column, value)

// qr_token is deliberately not selectable by clients; it is read only via agency_consignment_qr.
const ORDER_COLUMNS = 'id,agreement_id,client_order_ref,status,version,created_at'
const CONSIGNMENT_COLUMNS = 'id,order_id,gr_number,status,version,created_at,updated_at,freight_terms,cod_amount_paise'
const EVENT_COLUMNS = 'id,consignment_id,event,from_status,to_status,note,version_after,created_at'
const GOODS_REVISION_COLUMNS = 'id,goods_revision'
const GOODS_INVOICE_COLUMNS = 'consignment_id,position,invoice_number,invoice_date,invoice_value,eway_bill_number,packages'
// #138: read with the validity column; if the database does not have it yet, read without it.
const GOODS_INVOICE_COLUMNS_WITH_VALIDITY = `${GOODS_INVOICE_COLUMNS},eway_valid_until`
const GOODS_FIELDS: ReadonlySet<string> = new Set(Object.keys(FIELD_PROBLEMS))

interface GoodsInvoiceRow {
    consignment_id: string
    position: number
    invoice_number: string
    invoice_date: string | null
    invoice_value: number | string
    eway_bill_number: string | null
    packages: number | null
    eway_valid_until?: string | null
}

/** One invoice from the database (row or RPC echo); null when any field has an unexpected shape. */
function parseGoodsInvoice(raw: Record<string, unknown>): GoodsInvoice | null {
    const value = typeof raw.invoice_value === 'string' ? Number(raw.invoice_value) : raw.invoice_value
    const date = raw.invoice_date
    const ewb = raw.eway_bill_number
    const packages = raw.packages
    const until = raw.eway_valid_until ?? null
    if (until !== null && (typeof until !== 'string' || Number.isNaN(Date.parse(until)))) return null
    if (typeof raw.invoice_number !== 'string' || typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
    if (date !== null && (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date))) return null
    if (ewb !== null && (typeof ewb !== 'string' || !/^[0-9]{12}$/.test(ewb))) return null
    if (packages !== null && (typeof packages !== 'number' || !Number.isInteger(packages))) return null
    return {
        invoiceNumber: raw.invoice_number,
        invoiceDate: date as string | null,
        invoiceValue: value,
        ewayBillNumber: ewb as string | null,
        packages: packages as number | null,
        ...(until ? { ewayValidUntil: until } : {}),
    }
}

const ORDER_CLIENT_COLUMNS = 'id,agreement_id'
const AGREEMENT_NAME_COLUMNS = 'id,client_name'
const SITE_LABEL_COLUMNS = 'id,label'
const ORDER_LINE_SITE_COLUMNS = 'order_id,pickup_site_id,drop_site_id'

export const agencyConsignmentsApi = {
    listOrders: () => readOrdered<OrderRow>('agency_orders', ORDER_COLUMNS, 'Failed to load orders'),

    listConsignments: () =>
        readOrdered<ConsignmentRow>('agency_consignments', CONSIGNMENT_COLUMNS, 'Failed to load consignments'),

    listEvents: (consignmentId: string) =>
        readOrdered<ConsignmentEventRow>(
            'agency_consignment_events',
            EVENT_COLUMNS,
            'Failed to load delivery history',
            eq('consignment_id', consignmentId)
        ),

    /**
     * Client name and pickup / drop site labels per order. Five flat reads over RLS
     * (the same scopes as the orders list); the join happens here by id, never with
     * embedded selects. A site or agreement that cannot be read is simply left out.
     */
    async listOrderRoutes(): Promise<OrderRoute[]> {
        const [orders, agreements, sites, lines] = await Promise.all([
            readOrdered<OrderClient>('agency_orders', ORDER_CLIENT_COLUMNS, 'Failed to load routes'),
            readOrdered<AgreementName>('agency_client_agreements', AGREEMENT_NAME_COLUMNS, 'Failed to load routes'),
            readOrdered<SiteLabel>('agency_client_sites', SITE_LABEL_COLUMNS, 'Failed to load routes'),
            readOrdered<OrderLineSites>('agency_order_lines', ORDER_LINE_SITE_COLUMNS, 'Failed to load routes', undefined, {
                column: 'order_id',
                ascending: true,
            }),
        ])
        const clientName = new Map(agreements.map((a) => [a.id, a.client_name]))
        const siteLabel = new Map(sites.map((s) => [s.id, s.label]))
        const sitesByOrder = new Map<string, { pickup: Set<string>; drop: Set<string> }>()
        for (const line of lines) {
            let entry = sitesByOrder.get(line.order_id)
            if (!entry) {
                entry = { pickup: new Set<string>(), drop: new Set<string>() }
                sitesByOrder.set(line.order_id, entry)
            }
            const pickup = line.pickup_site_id ? siteLabel.get(line.pickup_site_id) : undefined
            const drop = line.drop_site_id ? siteLabel.get(line.drop_site_id) : undefined
            if (pickup) entry.pickup.add(pickup)
            if (drop) entry.drop.add(drop)
        }
        return orders.map((o) => {
            const entry = sitesByOrder.get(o.id)
            return {
                orderId: o.id,
                clientName: clientName.get(o.agreement_id) ?? null,
                pickupLabels: entry ? [...entry.pickup] : [],
                dropLabels: entry ? [...entry.drop] : [],
            }
        })
    },

    async createConsignment(orderId: string, idempotencyKey: string): Promise<CreateResult> {
        const fallback = 'Failed to create GR'
        const envelope = await callRpc(
            'agency_consignment_create',
            { p_order_id: orderId, p_idempotency_key: idempotencyKey },
            fallback
        )
        if (envelope.ok === true) {
            const { consignment_id: id, gr_number: gr, status, version } = envelope
            if (typeof id === 'string' && typeof gr === 'string' && typeof status === 'string' && PROOF_STATES.has(status) && typeof version === 'number') {
                return { ok: true, replay: envelope.replay === true, consignmentId: id, grNumber: gr, status: status as ProofState, version }
            }
            throw new UserFacingError(fallback)
        }
        return refusal(envelope, fallback)
    },

    async recordEvent(input: {
        consignmentId: string
        event: ProofEvent
        expectedVersion: number
        idempotencyKey: string
        note?: string | null
    }): Promise<EventResult> {
        const fallback = 'Failed to update the delivery'
        const envelope = await callRpc(
            'agency_consignment_event',
            {
                p_consignment_id: input.consignmentId,
                p_event: input.event,
                p_expected_version: input.expectedVersion,
                p_idempotency_key: input.idempotencyKey,
                p_note: input.note ?? null,
            },
            fallback
        )
        if (envelope.ok === true) {
            const { status, version } = envelope
            if (typeof status === 'string' && PROOF_STATES.has(status) && typeof version === 'number') {
                return { ok: true, replay: envelope.replay === true, status: status as ProofState, version }
            }
            throw new UserFacingError(fallback)
        }
        return {
            ...refusal(envelope, fallback),
            ...(typeof envelope.current_version === 'number' ? { currentVersion: envelope.current_version } : {}),
        }
    },

    async getQrToken(consignmentId: string): Promise<QrResult> {
        const fallback = 'Failed to load the QR code'
        const envelope = await callRpc('agency_consignment_qr', { p_consignment_id: consignmentId }, fallback)
        if (envelope.ok === true) {
            if (typeof envelope.qr_token === 'string' && envelope.qr_token.length > 0) return { ok: true, token: envelope.qr_token }
            throw new UserFacingError(fallback)
        }
        return refusal(envelope, fallback)
    },

    /**
     * Goods invoices and the goods revision of every readable consignment, for display. Kept apart
     * from listConsignments so the rest of the page still works if this part cannot be read. Both
     * reads are paged in a fixed order, so nothing is cut off at the API row limit. Editing never
     * starts from this list: it starts from readGoodsInvoices, which reads one LR in one snapshot.
     */
    async listGoodsInvoices(): Promise<GoodsInvoicesByConsignment> {
        const fallback = 'Failed to load invoices'
        const [revisionRows, rows] = await Promise.all([
            readAllPages<{ id: string; goods_revision: number }>('agency_consignments', GOODS_REVISION_COLUMNS, ['id'], fallback),
            readAllPages<GoodsInvoiceRow>(
                'agency_consignment_goods_invoices',
                GOODS_INVOICE_COLUMNS_WITH_VALIDITY,
                ['consignment_id', 'position'],
                fallback
            ).catch(() =>
                readAllPages<GoodsInvoiceRow>('agency_consignment_goods_invoices', GOODS_INVOICE_COLUMNS, ['consignment_id', 'position'], fallback)
            ),
        ])
        const revisions = new Map<string, number>()
        for (const r of revisionRows) {
            if (typeof r.goods_revision !== 'number') throw new UserFacingError(fallback)
            revisions.set(r.id, r.goods_revision)
        }
        const invoices = new Map<string, GoodsInvoice[]>()
        const sorted = [...rows].sort((a, b) => a.position - b.position)
        for (const row of sorted) {
            const parsed = parseGoodsInvoice(row as unknown as Record<string, unknown>)
            if (!parsed) throw new UserFacingError(fallback)
            const list = invoices.get(row.consignment_id) ?? []
            list.push(parsed)
            invoices.set(row.consignment_id, list)
        }
        return { revisions, invoices }
    },

    /** One LR's invoices, its goods revision and status, read together; the editor opens from this. */
    async readGoodsInvoices(consignmentId: string): Promise<GoodsInvoicesReadResult> {
        const fallback = 'Failed to load invoices'
        const envelope = await callRpc('agency_consignment_goods_invoices_read', { p_consignment_id: consignmentId }, fallback)
        if (envelope.ok === true) {
            const { revision, status, invoices } = envelope
            if (typeof revision !== 'number' || typeof status !== 'string' || !PROOF_STATES.has(status) || !Array.isArray(invoices)) {
                throw new UserFacingError(fallback)
            }
            const parsed = invoices.map((i) => (i && typeof i === 'object' ? parseGoodsInvoice(i as Record<string, unknown>) : null))
            if (parsed.some((i) => i === null)) throw new UserFacingError(fallback)
            return { ok: true, revision, status: status as ProofState, invoices: parsed as GoodsInvoice[] }
        }
        return refusal(envelope, fallback)
    },

    async setGoodsInvoices(input: {
        consignmentId: string
        invoices: GoodsInvoice[]
        expectedRevision: number
    }): Promise<GoodsInvoicesResult> {
        const fallback = 'Failed to save the invoices'
        const envelope = await callRpc(
            'agency_consignment_set_goods_invoices',
            {
                p_consignment_id: input.consignmentId,
                p_invoices: input.invoices.map((i) => ({
                    invoice_number: i.invoiceNumber,
                    invoice_date: i.invoiceDate,
                    invoice_value: i.invoiceValue,
                    eway_bill_number: i.ewayBillNumber,
                    packages: i.packages,
                    // #138: sent only when recorded, so a save works the same against a database
                    // that does not know the key yet.
                    ...(i.ewayValidUntil ? { eway_valid_until: i.ewayValidUntil } : {}),
                })),
                p_expected_revision: input.expectedRevision,
            },
            fallback
        )
        if (envelope.ok === true) {
            const { revision, invoices } = envelope
            if (typeof revision !== 'number' || !Array.isArray(invoices)) throw new UserFacingError(fallback)
            const parsed = invoices.map((i) => (i && typeof i === 'object' ? parseGoodsInvoice(i as Record<string, unknown>) : null))
            if (parsed.some((i) => i === null)) throw new UserFacingError(fallback)
            return { ok: true, revision, invoices: parsed as GoodsInvoice[] }
        }
        const base = refusal(envelope, fallback)
        const index = typeof envelope.index === 'number' && envelope.index >= 1 ? envelope.index : undefined
        const field = typeof envelope.field === 'string' && GOODS_FIELDS.has(envelope.field) ? (envelope.field as GoodsInvoiceField) : undefined
        let message = base.message
        if (index !== undefined) {
            if (base.error === 'invalid_invoice' && field) message = `Invoice ${index}: ${FIELD_PROBLEMS[field]}`
            else if (base.error === 'duplicate_invoice') message = `Invoice ${index}: this invoice number is already on this LR.`
            else if (base.error === 'duplicate_eway_bill') message = `Invoice ${index}: this e-way bill number is already on this LR.`
        }
        return {
            ...base,
            message,
            ...(typeof envelope.current_revision === 'number' ? { currentRevision: envelope.current_revision } : {}),
            ...(index !== undefined ? { index } : {}),
            ...(field ? { field } : {}),
        }
    },

    /**
     * Records who received an LR that is in transit, the goods' condition and, when the receiver
     * gave it, their delivery code. A wrong code is a typed refusal with the attempts left.
     */
    async recordDelivery(input: {
        consignmentId: string
        expectedVersion: number
        idempotencyKey: string
        receivedBy: string
        condition: DeliveryCondition
        note?: string | null
        deliveryCode?: string | null
    }): Promise<RecordDeliveryResult> {
        const fallback = 'Failed to record the delivery'
        const envelope = await callRpc(
            'agency_consignment_record_delivery',
            {
                p_consignment_id: input.consignmentId,
                p_expected_version: input.expectedVersion,
                p_idempotency_key: input.idempotencyKey,
                p_received_by: input.receivedBy,
                p_condition: input.condition,
                p_note: input.note ?? null,
                p_delivery_code: input.deliveryCode ?? null,
            },
            fallback
        )
        if (envelope.ok === true) {
            const { status, version, code_confirmed: confirmed } = envelope
            if (typeof status === 'string' && PROOF_STATES.has(status) && typeof version === 'number' && typeof confirmed === 'boolean') {
                return { ok: true, replay: envelope.replay === true, status: status as ProofState, version, codeConfirmed: confirmed }
            }
            throw new UserFacingError(fallback)
        }
        const base = refusal(envelope, fallback)
        const remaining = typeof envelope.attempts_remaining === 'number' ? envelope.attempts_remaining : undefined
        return {
            ...base,
            message:
                base.error === 'code_incorrect' && remaining !== undefined
                    ? `${base.message} ${remaining} ${remaining === 1 ? 'try' : 'tries'} left.`
                    : base.message,
            ...(typeof envelope.current_version === 'number' ? { currentVersion: envelope.current_version } : {}),
            ...(remaining !== undefined ? { attemptsRemaining: remaining } : {}),
        }
    },

    /** Everything the proof-of-delivery PDF prints, read in one snapshot. Every reader scope may call it. */
    async getDeliveryProof(consignmentId: string): Promise<DeliveryProofResult> {
        const fallback = 'Failed to load the proof of delivery'
        const envelope = await callRpc('agency_consignment_delivery_proof', { p_consignment_id: consignmentId }, fallback)
        if (envelope.ok === true) {
            const proof = parseDeliveryProof(envelope)
            if (!proof) throw new UserFacingError(fallback)
            return { ok: true, proof }
        }
        return refusal(envelope, fallback)
    },

    /** What the printable GR / LR shows (OPS-11). Owner, dispatcher or fleet manager; never a token, code or phone. */
    async getGrPrint(consignmentId: string): Promise<GrPrintResult> {
        const fallback = 'Failed to load the GR'
        const envelope = await callRpc('agency_consignment_gr_print', { p_consignment_id: consignmentId }, fallback)
        if (envelope.ok === true) {
            const print = parseGrPrint(envelope)
            if (!print) throw new UserFacingError(fallback)
            return { ok: true, print }
        }
        return refusal(envelope, fallback)
    },

    /** One LR's carton lines, their revision and what a label prints, read together. Every reader scope may call it. */
    async readCartons(consignmentId: string): Promise<CartonsReadResult> {
        const fallback = 'Failed to load the cartons'
        const envelope = await callRpc('agency_consignment_cartons_read', { p_consignment_id: consignmentId }, fallback)
        if (envelope.ok === true) {
            const read = parseCartonsRead(envelope)
            if (!read) throw new UserFacingError(fallback)
            return { ok: true, read }
        }
        return refusal(envelope, fallback)
    },

    /** Replaces an LR's carton lines, against the revision the editor was read at. */
    async setCartons(input: { consignmentId: string; lines: CartonLine[]; expectedRevision: number }): Promise<CartonsSaveResult> {
        const fallback = 'Failed to save the cartons'
        const envelope = await callRpc(
            'agency_consignment_set_cartons',
            {
                p_consignment_id: input.consignmentId,
                p_cartons: input.lines.map((l) => ({
                    description: l.description,
                    carton_count: l.count,
                    weight_kg: l.weightKg,
                    length_cm: l.lengthCm,
                    width_cm: l.widthCm,
                    height_cm: l.heightCm,
                })),
                p_expected_revision: input.expectedRevision,
            },
            fallback
        )
        if (envelope.ok === true) {
            const { revision, cartons } = envelope
            if (typeof revision !== 'number' || !Array.isArray(cartons)) throw new UserFacingError(fallback)
            const lines = cartons.map(parseCartonLine)
            if (lines.some((l) => l === null)) throw new UserFacingError(fallback)
            return { ok: true, revision, lines: lines as CartonLine[] }
        }
        const base = refusal(envelope, fallback)
        const index = typeof envelope.index === 'number' && envelope.index >= 1 ? envelope.index : undefined
        const field = typeof envelope.field === 'string' && CARTON_FIELDS.has(envelope.field) ? (envelope.field as CartonField) : undefined
        return {
            ...base,
            message: base.error === 'invalid_carton' && index !== undefined && field ? `Line ${index}: ${CARTON_FIELD_PROBLEMS[field]}` : base.message,
            ...(typeof envelope.current_revision === 'number' ? { currentRevision: envelope.current_revision } : {}),
            ...(index !== undefined ? { index } : {}),
            ...(field ? { field } : {}),
        }
    },

    async getTrackingLinkToken(consignmentId: string): Promise<TrackingLinkResult> {
        const fallback = 'Failed to load the tracking link'
        const envelope = await callRpc('agency_consignment_tracking_link', { p_consignment_id: consignmentId }, fallback)
        if (envelope.ok === true) {
            const token = envelope.tracking_token
            if (typeof token === 'string' && /^[0-9a-f]{64}$/.test(token)) return { ok: true, token }
            throw new UserFacingError(fallback)
        }
        return refusal(envelope, fallback)
    },
}

/** Consignee of an LR, for the consignee panel. Phone stays on the server unless the caller may read it. */
export async function readConsignee(consignmentId: string): Promise<ConsigneeReadResult> {
    const fallback = 'Failed to load the consignee'
    const envelope = await callRpc('agency_consignment_consignee_read', { p_consignment_id: consignmentId }, fallback)
    if (envelope.ok === true) {
        const name = typeof envelope.consignee_name === 'string' ? envelope.consignee_name : null
        const phone = typeof envelope.consignee_phone === 'string' ? envelope.consignee_phone : null
        return { ok: true, name, phone }
    }
    return refusal(envelope, fallback)
}

/**
 * Saves the consignee of an LR at the version the caller last read. Name and phone are both sent;
 * an empty value clears it. The phone is normalised by the server (and by lib/consignee before sending).
 */
export async function setConsignee(input: {
    consignmentId: string
    name: string | null
    phone: string | null
    expectedVersion: number
}): Promise<SetConsigneeResult> {
    const fallback = 'Failed to save the consignee'
    const envelope = await callRpc(
        'agency_consignment_set_consignee',
        {
            p_consignment_id: input.consignmentId,
            p_consignee_name: input.name,
            p_consignee_phone: input.phone,
            p_expected_version: input.expectedVersion,
        },
        fallback
    )
    if (envelope.ok === true) {
        if (typeof envelope.version === 'number') return { ok: true, version: envelope.version }
        throw new UserFacingError(fallback)
    }
    const refused = refusal(envelope, fallback)
    return typeof envelope.current_version === 'number' ? { ...refused, currentVersion: envelope.current_version } : refused
}

export const TRACKING_LINK_NO_ORIGIN =
    'This app build has no website address for sharing links. Copy the tracking link from the Truck Opti website instead.'

/**
 * The public tracking address for a token: the current site on the web, the configured
 * website in the Android app (never https://localhost). Throws a UserFacingError when the
 * app has no website address to put in the link.
 */
export function trackingLinkUrl(token: string, origin: string | null = publicWebOrigin()): string {
    if (!origin) throw new UserFacingError(TRACKING_LINK_NO_ORIGIN)
    return `${origin.replace(/\/+$/, '')}/t/${token}`
}
