import { supabase } from '../lib/supabase'
import { normaliseTrackingToken } from './publicTrackingApi'

/**
 * BOOK-12: public tracking link for a marketplace shipment, /s/<token>.
 * link() asks shipment_tracking_link (owner only) for the shipment's token;
 * track() reads public_track_shipment, which works signed out and answers only
 * the reference, route, pickup date, status and step trail
 * (20261211022000_public_shipment_tracking.sql).
 *
 * The answer is validated field by field; anything unexpected is treated as an error.
 */

export type ShipmentTrackingStatus = 'pending' | 'in_transit' | 'delivered' | 'cancelled'
export type ShipmentTrackingStep = 'booked' | 'driver_assigned' | 'in_transit' | 'delivered' | 'cancelled'

export interface ShipmentTrackingEvent {
    status: ShipmentTrackingStep
    at: string
}

export interface PublicShipmentTracking {
    reference: string
    origin: string
    destination: string
    pickupDate: string | null
    status: ShipmentTrackingStatus
    driverAssigned: boolean
    updatedAt: string
    events: ShipmentTrackingEvent[]
}

export type PublicShipmentTrackingResult =
    | { ok: true; tracking: PublicShipmentTracking }
    | { ok: false; error: 'not_found' | 'unavailable' }

const STATUSES: ReadonlySet<string> = new Set(['pending', 'in_transit', 'delivered', 'cancelled'])
const STEPS: ReadonlySet<string> = new Set(['booked', 'driver_assigned', 'in_transit', 'delivered', 'cancelled'])

type RpcClient = {
    rpc: (name: string, params: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>
}

function isTime(value: unknown): value is string {
    return typeof value === 'string' && !Number.isNaN(Date.parse(value))
}

function envelopeOf(data: unknown): Record<string, unknown> | null {
    const envelope = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null | undefined
    return envelope && typeof envelope === 'object' ? envelope : null
}

function parse(data: unknown): PublicShipmentTrackingResult {
    const envelope = envelopeOf(data)
    if (!envelope) return { ok: false, error: 'unavailable' }
    if (envelope.ok === false) return { ok: false, error: envelope.error === 'not_found' ? 'not_found' : 'unavailable' }
    if (envelope.ok !== true) return { ok: false, error: 'unavailable' }

    const { reference, origin, destination, pickup_date, status, driver_assigned, updated_at, events } = envelope
    if (
        typeof reference !== 'string' ||
        typeof origin !== 'string' ||
        typeof destination !== 'string' ||
        (pickup_date !== null && pickup_date !== undefined && typeof pickup_date !== 'string') ||
        typeof status !== 'string' ||
        !STATUSES.has(status) ||
        typeof driver_assigned !== 'boolean' ||
        !isTime(updated_at) ||
        !Array.isArray(events)
    ) {
        return { ok: false, error: 'unavailable' }
    }
    const trail: ShipmentTrackingEvent[] = []
    for (const e of events) {
        const row = e as Record<string, unknown> | null
        if (!row || typeof row.status !== 'string' || !STEPS.has(row.status) || !isTime(row.at)) {
            return { ok: false, error: 'unavailable' }
        }
        trail.push({ status: row.status as ShipmentTrackingStep, at: row.at })
    }
    return {
        ok: true,
        tracking: {
            reference,
            origin,
            destination,
            pickupDate: typeof pickup_date === 'string' ? pickup_date : null,
            status: status as ShipmentTrackingStatus,
            driverAssigned: driver_assigned,
            updatedAt: updated_at,
            events: trail,
        },
    }
}

/** The public link for a token: <origin>/s/<token>. */
export function shipmentTrackingUrl(token: string, origin: string): string {
    return `${origin.replace(/\/+$/, '')}/s/${token}`
}

export const publicShipmentTrackingApi = {
    async track(rawToken: string | undefined | null): Promise<PublicShipmentTrackingResult> {
        const token = normaliseTrackingToken(rawToken)
        if (!token) return { ok: false, error: 'not_found' }
        // Call as a method: the client's rpc() relies on `this`.
        const client = supabase as unknown as RpcClient
        const { data, error } = await client.rpc('public_track_shipment', { p_token: token })
        if (error) return { ok: false, error: 'unavailable' }
        return parse(data)
    },

    /** The shareable link for one of the caller's shipments, or null when it cannot be made. */
    async link(shipmentId: string, origin: string = window.location.origin): Promise<string | null> {
        const client = supabase as unknown as RpcClient
        const { data, error } = await client.rpc('shipment_tracking_link', { p_shipment_id: shipmentId })
        if (error) return null
        const envelope = envelopeOf(data)
        if (!envelope || envelope.ok !== true) return null
        const token = normaliseTrackingToken(typeof envelope.tracking_token === 'string' ? envelope.tracking_token : null)
        return token ? shipmentTrackingUrl(token, origin) : null
    },
}
