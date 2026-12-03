import { supabase } from '../lib/supabase'
import type { ProofState } from '../lib/grLr'

/**
 * Public tracking link (#70): reads public_track_consignment of
 * 20261203060000_public_consignment_tracking.sql. Works signed out (anon).
 *
 * The answer is validated field by field; anything unexpected is treated as an error,
 * so the page never shows a half-understood response.
 */

export interface PublicTrackingEvent {
    status: ProofState
    at: string
}

export interface PublicTracking {
    grNumber: string
    status: ProofState
    agencyName: string
    updatedAt: string
    events: PublicTrackingEvent[]
    /** The receiver's 4-digit code, only while the goods are on the way; null after delivery. */
    deliveryCode: string | null
}

export type PublicTrackingResult =
    | { ok: true; tracking: PublicTracking }
    | { ok: false; error: 'not_found' | 'unavailable' }

const TOKEN_RE = /^[0-9a-f]{64}$/
const PROOF_STATES: ReadonlySet<string> = new Set(['created', 'picked_up', 'in_transit', 'delivered', 'receipt_confirmed', 'disputed'])

type RpcClient = {
    rpc: (name: string, params: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>
}

/** Lower-cases and trims a token pasted from a message; null when it cannot be one. */
export function normaliseTrackingToken(raw: string | undefined | null): string | null {
    const token = (raw ?? '').trim().toLowerCase()
    return TOKEN_RE.test(token) ? token : null
}

function isTime(value: unknown): value is string {
    return typeof value === 'string' && !Number.isNaN(Date.parse(value))
}

function parse(data: unknown): PublicTrackingResult {
    const envelope = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null | undefined
    if (!envelope || typeof envelope !== 'object') return { ok: false, error: 'unavailable' }
    if (envelope.ok === false) return { ok: false, error: envelope.error === 'not_found' ? 'not_found' : 'unavailable' }
    if (envelope.ok !== true) return { ok: false, error: 'unavailable' }

    const { gr_number, status, agency_name, updated_at, events, delivery_code } = envelope
    if (
        typeof gr_number !== 'string' ||
        typeof status !== 'string' ||
        !PROOF_STATES.has(status) ||
        typeof agency_name !== 'string' ||
        !isTime(updated_at) ||
        !Array.isArray(events) ||
        (delivery_code !== undefined && delivery_code !== null && (typeof delivery_code !== 'string' || !/^[0-9]{4}$/.test(delivery_code)))
    ) {
        return { ok: false, error: 'unavailable' }
    }
    const trail: PublicTrackingEvent[] = []
    for (const e of events) {
        const row = e as Record<string, unknown> | null
        if (!row || typeof row.status !== 'string' || !PROOF_STATES.has(row.status) || !isTime(row.at)) {
            return { ok: false, error: 'unavailable' }
        }
        trail.push({ status: row.status as ProofState, at: row.at })
    }
    return {
        ok: true,
        tracking: {
            grNumber: gr_number,
            status: status as ProofState,
            agencyName: agency_name,
            updatedAt: updated_at,
            events: trail,
            deliveryCode: typeof delivery_code === 'string' ? delivery_code : null,
        },
    }
}

export const publicTrackingApi = {
    async track(rawToken: string | undefined | null): Promise<PublicTrackingResult> {
        const token = normaliseTrackingToken(rawToken)
        if (!token) return { ok: false, error: 'not_found' }
        // Call as a method: the client's rpc() relies on `this`.
        const client = supabase as unknown as RpcClient
        const { data, error } = await client.rpc('public_track_consignment', { p_token: token })
        if (error) return { ok: false, error: 'unavailable' }
        return parse(data)
    },
}
