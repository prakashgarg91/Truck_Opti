import { supabase } from '../lib/supabase'
import { UserFacingError, portalDenialMessage } from '../utils/userFacingError'
import { throwIfSubscriptionError } from '../lib/subscriptionGuard'
import type { PaymentMode, TyreEventKind } from '../lib/fleetCare'

/**
 * Agency fuel logs and tyre management (TO-150): reads over RLS and the four SECURITY DEFINER
 * commands of 20261130010000_fuel_tyre_management.sql. The database re-validates every value; this
 * module only shapes calls and results.
 *
 * Result contract (same as agencyExpensesApi): a business refusal is a typed RESULT, never an
 * exception; controlled database exceptions surface an approved plain message; anything else
 * collapses to the caller's fallback. supabase.rpc / supabase.from are always called as methods.
 */

export interface TruckRow {
    id: string
    rc_number: string
    vehicle_type: string
}

export interface FuelLogRow {
    id: string
    truck_id: string
    filled_on: string
    litres: number
    price_per_litre: number
    total_amount: number
    odometer_km: number
    station: string | null
    payment_mode: PaymentMode | null
    receipt_ref: string | null
    created_at: string
}

export type TyreStatus = 'stock' | 'fitted' | 'retired'

export interface TyreRow {
    id: string
    serial_no: string
    brand: string
    size: string
    purchase_date: string
    cost: number
    status: TyreStatus
    truck_id: string | null
    position: string | null
    version: number
    created_at: string
}

export interface TyreEventRow {
    id: string
    tyre_id: string
    truck_id: string | null
    event: TyreEventKind
    position: string | null
    odometer_km: number | null
    event_on: string
    notes: string | null
    created_at: string
}

export type FleetCareErrorCode =
    | 'forbidden_scope'
    | 'idempotency_key_required'
    | 'idempotency_key_reused'
    | 'truck_not_found'
    | 'invalid_litres'
    | 'invalid_price'
    | 'invalid_amount'
    | 'invalid_odometer'
    | 'odometer_not_increasing'
    | 'odometer_jump_too_large'
    | 'future_date'
    | 'date_too_old'
    | 'station_too_long'
    | 'receipt_too_long'
    | 'invalid_payment_mode'
    | 'serial_required'
    | 'serial_too_long'
    | 'serial_exists'
    | 'brand_required'
    | 'size_required'
    | 'invalid_event'
    | 'truck_required'
    | 'position_required'
    | 'position_too_long'
    | 'position_occupied'
    | 'odometer_before_last_event'
    | 'notes_too_long'
    | 'tyre_not_found'
    | 'tyre_already_fitted'
    | 'tyre_not_on_truck'
    | 'tyre_not_in_stock'
    | 'tyre_retired'
    | 'tyre_fitted'
    | 'version_conflict'
    | 'unknown'

export type Refusal = {
    ok: false
    error: FleetCareErrorCode
    message: string
    previousKm?: number
    lastKm?: number
    currentVersion?: number
}

export type FuelLogResult = { ok: true; logId: string; replay: boolean } | Refusal
export type TyreAddResult = { ok: true; tyreId: string; replay: boolean } | Refusal
export type TyreEventResult = { ok: true; eventId: string; replay: boolean; status: TyreStatus } | Refusal
export type TyreRetireResult = { ok: true; replay: boolean; version: number } | Refusal

export type FuelLogInput = {
    truckId: string
    filledOn: string
    litres: number
    pricePerLitre: number
    totalAmount: number
    odometerKm: number
    station: string | null
    paymentMode: PaymentMode | null
    receiptRef: string | null
    idempotencyKey: string
}

export type TyreAddInput = {
    serialNo: string
    brand: string
    size: string
    purchaseDate: string
    cost: number
    idempotencyKey: string
}

export type TyreEventInput = {
    tyreId: string
    event: TyreEventKind
    truckId: string | null
    position: string | null
    odometerKm: number | null
    eventOn: string
    notes: string | null
    idempotencyKey: string
}

const STATIC_MESSAGES: Readonly<Record<Exclude<FleetCareErrorCode, 'unknown'>, string>> = Object.freeze({
    forbidden_scope: 'Only fleet managers and finance can record or change this. You can view it.',
    idempotency_key_required: 'This request could not be identified. Reload the page and try again.',
    idempotency_key_reused: 'This request was already used for different details. Check the form and save again.',
    truck_not_found: 'That truck was not found. Reload and choose another.',
    invalid_litres: 'Litres must be between 1 and 1,000.',
    invalid_price: 'Enter a price per litre between 0 and 10,000.',
    invalid_amount: 'Enter an amount between 0 and 1,00,00,000 rupees.',
    invalid_odometer: 'Enter a valid odometer reading in km.',
    odometer_not_increasing: 'The odometer must be higher than the last fill for this truck.',
    odometer_jump_too_large: 'The odometer is more than 5,000 km above the last fill. Check the reading.',
    future_date: 'The date cannot be in the future.',
    date_too_old: 'The date cannot be more than 5 years ago.',
    station_too_long: 'The station name is too long. Keep it within 120 characters.',
    receipt_too_long: 'The receipt reference is too long. Keep it within 60 characters.',
    invalid_payment_mode: 'Choose a valid payment mode.',
    serial_required: 'Enter the tyre serial number.',
    serial_too_long: 'The serial number is too long. Keep it within 50 characters.',
    serial_exists: 'A tyre with this serial number is already recorded.',
    brand_required: 'Enter a brand (up to 60 characters).',
    size_required: 'Enter a size (up to 30 characters).',
    invalid_event: 'Choose what happened to the tyre.',
    truck_required: 'Choose a truck for this event.',
    position_required: 'Enter the position, for example FL or RR2.',
    position_too_long: 'The position is too long. Keep it within 20 characters.',
    position_occupied: 'Another tyre is already in that position on this truck.',
    odometer_before_last_event: 'The odometer is below the last recorded event for this tyre.',
    notes_too_long: 'The notes are too long. Keep them within 300 characters.',
    tyre_not_found: 'That tyre was not found. Reload and choose another.',
    tyre_already_fitted: 'This tyre is already fitted. Remove it from the truck first.',
    tyre_not_on_truck: 'This tyre is not fitted on that truck.',
    tyre_not_in_stock: 'Only a tyre in stock can be sent for retread.',
    tyre_retired: 'A retired tyre cannot be used again.',
    tyre_fitted: 'Remove the tyre from the truck before retiring it.',
    version_conflict: 'This tyre changed. Reload to continue.',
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

/** Commands guarded server-side by agency_subscription_assert (record_add). */
const SUBSCRIPTION_GUARDED: ReadonlySet<string> = new Set([
    'agency_fuel_log_record',
    'agency_tyre_add',
    'agency_tyre_event_record',
    'agency_tyre_retire',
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
const km = (v: number) => v.toLocaleString('en-IN')
const toNumber = (v: unknown): number => (typeof v === 'number' ? v : Number(v))

function refusal(envelope: Envelope, fallback: string): Refusal {
    const raw = envelope.error
    const code: FleetCareErrorCode =
        typeof raw === 'string' && Object.prototype.hasOwnProperty.call(STATIC_MESSAGES, raw) ? (raw as FleetCareErrorCode) : 'unknown'
    const previousKm = num(envelope.previous_km)
    const lastKm = num(envelope.last_km)
    const currentVersion = num(envelope.current_version)
    let message = code === 'unknown' ? fallback : STATIC_MESSAGES[code]
    if (code === 'odometer_not_increasing' && previousKm !== undefined) {
        message = `The odometer must be higher than the last fill (${km(previousKm)} km).`
    }
    if (code === 'odometer_jump_too_large' && previousKm !== undefined) {
        message = `The odometer is more than 5,000 km above the last fill (${km(previousKm)} km). Check the reading.`
    }
    if (code === 'odometer_before_last_event' && lastKm !== undefined) {
        message = `The odometer cannot be below the tyre's last recorded event (${km(lastKm)} km).`
    }
    return {
        ok: false,
        error: code,
        message,
        ...(previousKm !== undefined ? { previousKm } : {}),
        ...(lastKm !== undefined ? { lastKm } : {}),
        ...(currentVersion !== undefined ? { currentVersion } : {}),
    }
}

type Chain = {
    order: (col: string, opts: { ascending: boolean }) => Promise<{ data: unknown; error: unknown }>
}

async function readOrdered<T>(
    table: string,
    columns: string,
    fallback: string,
    orderBy: { column: string; ascending: boolean },
    orderBy2?: { column: string; ascending: boolean }
): Promise<T[]> {
    const client = supabase as unknown as { from: (name: string) => { select: (cols: string) => unknown } }
    const query = client.from(table).select(columns) as Chain
    const { data, error } = await query.order(orderBy.column, { ascending: orderBy.ascending })
    if (error) throw new UserFacingError(portalDenialMessage(error) ?? fallback)
    const rows = (data ?? []) as T[]
    if (!orderBy2) return rows
    return [...rows].sort((a, b) => {
        const x = (a as Record<string, unknown>)[orderBy2.column]
        const y = (b as Record<string, unknown>)[orderBy2.column]
        if (x === y) return 0
        const cmp = String(x) < String(y) ? -1 : 1
        return orderBy2.ascending ? cmp : -cmp
    })
}

/** Rows the backend returns per response. A page shorter than this is the last one. */
const PAGE_SIZE = 1000

/** The slice of a supabase query builder that paged reads use. */
type PagedQuery = {
    gte: (column: string, value: string) => PagedQuery
    lte: (column: string, value: string) => PagedQuery
    order: (column: string, opts: { ascending: boolean }) => PagedQuery
    range: (from: number, to: number) => Promise<{ data: unknown; error: unknown }>
}

/** Inclusive calendar-day range, YYYY-MM-DD on both ends. */
export type DayRange = { from: string; to: string }

/**
 * Reads every row of a table in PAGE_SIZE slices with .range(), so the backend's per-response cap
 * cannot silently truncate a list. `configure` adds filters before ordering. The sort always ends
 * with id, so rows that share a sort key cannot repeat or drop between pages.
 */
async function readAllPages<T>(
    table: string,
    columns: string,
    fallback: string,
    orderBy: { column: string; ascending: boolean }[],
    configure?: (query: PagedQuery) => PagedQuery
): Promise<T[]> {
    const client = supabase as unknown as { from: (name: string) => { select: (cols: string) => unknown } }
    const rows: T[] = []
    for (let offset = 0; ; offset += PAGE_SIZE) {
        let query = client.from(table).select(columns) as PagedQuery
        if (configure) query = configure(query)
        for (const o of [...orderBy, { column: 'id', ascending: true }]) query = query.order(o.column, { ascending: o.ascending })
        const { data, error } = await query.range(offset, offset + PAGE_SIZE - 1)
        if (error) throw new UserFacingError(portalDenialMessage(error) ?? fallback)
        const page = (data ?? []) as T[]
        rows.push(...page)
        if (page.length < PAGE_SIZE) return rows
    }
}

export const agencyFleetCareApi = {
    listTrucks: () =>
        readOrdered<TruckRow>('agency_trucks', 'id,rc_number,vehicle_type', 'Failed to load trucks', { column: 'rc_number', ascending: true }),

    /**
     * Fuel logs ordered by odometer. With a range, only fills whose filled_on is inside it are read
     * (inclusive). Without one, every fill is read.
     */
    listFuelLogs: (range?: DayRange) =>
        readAllPages<FuelLogRow>(
            'agency_fuel_logs',
            'id,truck_id,filled_on,litres,price_per_litre,total_amount,odometer_km,station,payment_mode,receipt_ref,created_at',
            'Failed to load fuel logs',
            [{ column: 'odometer_km', ascending: true }],
            range ? (query) => query.gte('filled_on', range.from).lte('filled_on', range.to) : undefined
        ).then((rows) =>
            rows.map((r) => ({
                ...r,
                litres: toNumber(r.litres),
                price_per_litre: toNumber(r.price_per_litre),
                total_amount: toNumber(r.total_amount),
                odometer_km: toNumber(r.odometer_km),
            }))
        ),

    listTyres: () =>
        readAllPages<TyreRow>(
            'agency_tyres',
            'id,serial_no,brand,size,purchase_date,cost,status,truck_id,position,version,created_at',
            'Failed to load tyres',
            [{ column: 'serial_no', ascending: true }]
        ).then((rows) => rows.map((r) => ({ ...r, cost: toNumber(r.cost), version: toNumber(r.version) }))),

    listTyreEvents: () =>
        readAllPages<TyreEventRow>(
            'agency_tyre_events',
            'id,tyre_id,truck_id,event,position,odometer_km,event_on,notes,created_at',
            'Failed to load tyre history',
            [
                { column: 'event_on', ascending: true },
                { column: 'created_at', ascending: true },
            ]
        ).then((rows) => rows.map((r) => ({ ...r, odometer_km: r.odometer_km === null ? null : toNumber(r.odometer_km) }))),

    async recordFuelLog(input: FuelLogInput): Promise<FuelLogResult> {
        const fallback = 'Failed to save fuel log'
        const envelope = await callRpc(
            'agency_fuel_log_record',
            {
                p_truck_id: input.truckId,
                p_filled_on: input.filledOn,
                p_litres: input.litres,
                p_price_per_litre: input.pricePerLitre,
                p_total_amount: input.totalAmount,
                p_odometer_km: input.odometerKm,
                p_station: input.station,
                p_payment_mode: input.paymentMode,
                p_receipt_ref: input.receiptRef,
                p_idempotency_key: input.idempotencyKey,
            },
            fallback
        )
        if (envelope.ok === true) {
            if (typeof envelope.log_id === 'string') return { ok: true, logId: envelope.log_id, replay: envelope.replay === true }
            throw new UserFacingError(fallback)
        }
        return refusal(envelope, fallback)
    },

    async addTyre(input: TyreAddInput): Promise<TyreAddResult> {
        const fallback = 'Failed to save tyre'
        const envelope = await callRpc(
            'agency_tyre_add',
            {
                p_serial_no: input.serialNo,
                p_brand: input.brand,
                p_size: input.size,
                p_purchase_date: input.purchaseDate,
                p_cost: input.cost,
                p_idempotency_key: input.idempotencyKey,
            },
            fallback
        )
        if (envelope.ok === true) {
            if (typeof envelope.tyre_id === 'string') return { ok: true, tyreId: envelope.tyre_id, replay: envelope.replay === true }
            throw new UserFacingError(fallback)
        }
        return refusal(envelope, fallback)
    },

    async recordTyreEvent(input: TyreEventInput): Promise<TyreEventResult> {
        const fallback = 'Failed to save tyre event'
        const envelope = await callRpc(
            'agency_tyre_event_record',
            {
                p_tyre_id: input.tyreId,
                p_event: input.event,
                p_truck_id: input.truckId,
                p_position: input.position,
                p_odometer_km: input.odometerKm,
                p_event_on: input.eventOn,
                p_notes: input.notes,
                p_idempotency_key: input.idempotencyKey,
            },
            fallback
        )
        if (envelope.ok === true) {
            if (typeof envelope.event_id === 'string' && typeof envelope.status === 'string') {
                return { ok: true, eventId: envelope.event_id, replay: envelope.replay === true, status: envelope.status as TyreStatus }
            }
            throw new UserFacingError(fallback)
        }
        return refusal(envelope, fallback)
    },

    async retireTyre(input: { tyreId: string; expectedVersion: number }): Promise<TyreRetireResult> {
        const fallback = 'Failed to retire tyre'
        const envelope = await callRpc(
            'agency_tyre_retire',
            { p_tyre_id: input.tyreId, p_expected_version: input.expectedVersion },
            fallback
        )
        if (envelope.ok === true) {
            return { ok: true, replay: envelope.replay === true, version: num(envelope.version) ?? input.expectedVersion + 1 }
        }
        return refusal(envelope, fallback)
    },
}
