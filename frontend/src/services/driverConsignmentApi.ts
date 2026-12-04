import { supabase } from '../lib/supabase'
import type { DeliveryCondition } from '../lib/deliveryProof'

/**
 * Driver app: the delivery proof of the consignment on the driver's own trip (#70, migration 20261208050000).
 * The driver never reads the receiver's code: the trip read returns no code, and the deliver call only sends
 * what the receiver told the driver. Every refusal is a typed envelope; raw server text is never shown.
 */

export type DriverDeliveryErrorCode =
    | 'driver_not_found'
    | 'driver_not_approved'
    | 'not_assigned'
    | 'not_found'
    | 'key_too_long'
    | 'idempotency_key_required'
    | 'idempotency_key_reused'
    | 'invalid_receiver'
    | 'invalid_condition'
    | 'invalid_code'
    | 'note_too_long'
    | 'note_required'
    | 'version_conflict'
    | 'already_delivered'
    | 'illegal_transition'
    | 'code_incorrect'
    | 'code_locked'
    | 'unknown'

export interface DriverRouteSite {
    label: string
    city: string
}

export interface DriverTripConsignment {
    consignmentId: string
    grNumber: string
    status: string
    version: number
    deliveryRecorded: boolean
    attemptsRemaining: number
    lockedUntil: string | null
    pickupSites: DriverRouteSite[]
    dropSites: DriverRouteSite[]
}

export type DriverTripConsignmentsResult =
    | { ok: true; consignments: DriverTripConsignment[] }
    | { ok: false; error: DriverDeliveryErrorCode; message: string }

export type DriverDeliverResult =
    | { ok: true; replay: boolean; status: string; version: number; codeConfirmed: boolean }
    | {
          ok: false
          error: DriverDeliveryErrorCode
          message: string
          currentVersion?: number
          attemptsRemaining?: number
          lockedUntil?: string
      }

export const DRIVER_DELIVERY_ERROR_MESSAGES: Readonly<Record<Exclude<DriverDeliveryErrorCode, 'unknown'>, string>> = Object.freeze({
    driver_not_found: 'Your driver profile could not be found. Sign in again or contact your agency.',
    driver_not_approved: 'Your driver account is not approved yet, so you cannot record a delivery.',
    not_assigned: 'This trip is no longer assigned to you, so the delivery cannot be recorded from here.',
    not_found: 'This LR is not on your trip. Reload the trip and try again.',
    key_too_long: 'This request could not be sent. Reload the trip and try again.',
    idempotency_key_required: 'This request could not be sent. Reload the trip and try again.',
    idempotency_key_reused: 'This delivery was already sent with a different entry. Reload the trip to see its state.',
    invalid_receiver: 'Enter the name of the person who received the goods (up to 120 characters).',
    invalid_condition: 'Choose the condition of the goods.',
    invalid_code: 'The delivery code is 4 digits. Check it with the receiver.',
    note_too_long: 'The note is too long. Keep it under 500 characters.',
    note_required: 'Add a note saying what was damaged or short.',
    version_conflict: 'This LR changed. Reload the trip to continue.',
    already_delivered: 'This LR is already delivered.',
    illegal_transition: 'This LR cannot be delivered at this stage. Reload the trip to see its state.',
    code_incorrect: 'That delivery code is wrong. Check it with the receiver.',
    code_locked: 'Too many wrong codes. The code is locked for 15 minutes. You can still record the delivery without it.',
})

const KNOWN_CODES: ReadonlySet<string> = new Set(Object.keys(DRIVER_DELIVERY_ERROR_MESSAGES))

const FALLBACK_LOAD = 'Could not load the delivery proof for this trip. Check your connection and try again.'
const FALLBACK_DELIVER = 'Could not record the delivery. Check your connection and try again.'

interface Envelope {
    ok?: unknown
    error?: unknown
    [key: string]: unknown
}

type RpcClient = {
    rpc: (name: string, params: Record<string, unknown>) => Promise<{ data: unknown; error: { message?: unknown } | null }>
}

function unwrap(data: unknown): Envelope | null {
    const envelope = (Array.isArray(data) ? data[0] : data) as Envelope | null | undefined
    return envelope && typeof envelope.ok === 'boolean' ? envelope : null
}

function errorCode(envelope: Envelope): DriverDeliveryErrorCode {
    const raw = envelope.error
    return typeof raw === 'string' && KNOWN_CODES.has(raw) ? (raw as DriverDeliveryErrorCode) : 'unknown'
}

function sites(raw: unknown): DriverRouteSite[] {
    if (!Array.isArray(raw)) return []
    return raw
        .filter((s): s is Record<string, unknown> => !!s && typeof s === 'object')
        .map((s) => ({ label: String(s.label ?? ''), city: String(s.city ?? '') }))
}

async function callRpc(name: string, args: Record<string, unknown>): Promise<{ data: unknown; error: { message?: unknown } | null }> {
    // Call as a method: the client's rpc() relies on `this`; a detached call crashes.
    const client = supabase as unknown as RpcClient
    return client.rpc(name, args)
}

/**
 * Reads the LRs of the driver's trip (the job offer id from the trip route). Returns no delivery code, no
 * tokens: only what the driver needs to record the delivery.
 */
export async function listDriverTripConsignments(jobOfferId: string): Promise<DriverTripConsignmentsResult> {
    let response: { data: unknown; error: { message?: unknown } | null }
    try {
        response = await callRpc('agency_driver_consignment_for_job', { p_job_offer_id: jobOfferId })
    } catch {
        return { ok: false, error: 'unknown', message: FALLBACK_LOAD }
    }
    if (response.error) return { ok: false, error: 'unknown', message: FALLBACK_LOAD }
    const envelope = unwrap(response.data)
    if (!envelope) return { ok: false, error: 'unknown', message: FALLBACK_LOAD }
    if (envelope.ok !== true) {
        const code = errorCode(envelope)
        return { ok: false, error: code, message: code === 'unknown' ? FALLBACK_LOAD : DRIVER_DELIVERY_ERROR_MESSAGES[code] }
    }
    const rows = Array.isArray(envelope.consignments) ? envelope.consignments : []
    const consignments: DriverTripConsignment[] = rows
        .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object')
        .map((r) => ({
            consignmentId: String(r.consignment_id ?? ''),
            grNumber: String(r.gr_number ?? ''),
            status: String(r.status ?? ''),
            version: typeof r.version === 'number' ? r.version : 0,
            deliveryRecorded: r.delivery_recorded === true,
            attemptsRemaining: typeof r.attempts_remaining === 'number' ? r.attempts_remaining : 0,
            lockedUntil: typeof r.locked_until === 'string' ? r.locked_until : null,
            pickupSites: sites(r.pickup_sites),
            dropSites: sites(r.drop_sites),
        }))
    return { ok: true, consignments }
}

export interface DeliverDriverConsignmentInput {
    jobOfferId: string
    consignmentId: string
    expectedVersion: number
    idempotencyKey: string
    receivedBy: string
    condition: DeliveryCondition
    note?: string | null
    /** What the receiver told the driver. Empty means no code: the delivery is recorded as not confirmed. */
    deliveryCode?: string | null
}

/** Records the delivery of one LR on the driver's trip. The same idempotency key is safe to send again. */
export async function deliverDriverConsignment(input: DeliverDriverConsignmentInput): Promise<DriverDeliverResult> {
    let response: { data: unknown; error: { message?: unknown } | null }
    try {
        response = await callRpc('agency_driver_consignment_deliver', {
            p_job_offer_id: input.jobOfferId,
            p_consignment_id: input.consignmentId,
            p_expected_version: input.expectedVersion,
            p_idempotency_key: input.idempotencyKey,
            p_received_by: input.receivedBy,
            p_condition: input.condition,
            p_note: input.note ?? null,
            p_delivery_code: input.deliveryCode ?? null,
        })
    } catch {
        return { ok: false, error: 'unknown', message: FALLBACK_DELIVER }
    }
    if (response.error) return { ok: false, error: 'unknown', message: FALLBACK_DELIVER }
    const envelope = unwrap(response.data)
    if (!envelope) return { ok: false, error: 'unknown', message: FALLBACK_DELIVER }

    if (envelope.ok === true) {
        const { status, version, code_confirmed: confirmed } = envelope
        if (typeof status === 'string' && typeof version === 'number' && typeof confirmed === 'boolean') {
            return { ok: true, replay: envelope.replay === true, status, version, codeConfirmed: confirmed }
        }
        return { ok: false, error: 'unknown', message: FALLBACK_DELIVER }
    }

    const code = errorCode(envelope)
    const remaining = typeof envelope.attempts_remaining === 'number' ? envelope.attempts_remaining : undefined
    const base = code === 'unknown' ? FALLBACK_DELIVER : DRIVER_DELIVERY_ERROR_MESSAGES[code]
    const message =
        code === 'code_incorrect' && remaining !== undefined
            ? `${base} ${remaining} ${remaining === 1 ? 'try' : 'tries'} left.`
            : base
    return {
        ok: false,
        error: code,
        message,
        ...(typeof envelope.current_version === 'number' ? { currentVersion: envelope.current_version } : {}),
        ...(remaining !== undefined ? { attemptsRemaining: remaining } : {}),
        ...(typeof envelope.locked_until === 'string' ? { lockedUntil: envelope.locked_until } : {}),
    }
}
