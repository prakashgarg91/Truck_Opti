import { supabase } from '../lib/supabase'
import { agencyTrackingApi } from './agencyTrackingApi'
import type { PingOutcome, PingSample } from '../lib/tripLocationSharing'
import { logger } from '../utils/logger'

/**
 * Driver-side wrapper around the agency tracking RPC tracking_ping_record.
 *
 * Note on ids: tracking_ping_record takes an agency_jobs.id, while the driver
 * trip page works with a job_offers.id. Drivers cannot read agency_jobs under
 * RLS, so the id is resolved by the server RPC driver_trip_agency_job, which
 * answers only for the calling driver's own offer. Anything other than an
 * explicit "ok and can_share_location" yields null; the UI treats null as
 * "sharing not available for this trip" and never guesses.
 */

type ConsentResult = { data: unknown; error: { message?: string } | null }

/** Loose query builder for driver_trip_location_consents (not in the generated database types). */
type ConsentBuilder = PromiseLike<ConsentResult> & {
    select: (columns: string) => ConsentBuilder
    insert: (row: Record<string, unknown>) => ConsentBuilder
    update: (row: Record<string, unknown>) => ConsentBuilder
    eq: (column: string, value: string) => ConsentBuilder
    is: (column: string, value: null) => ConsentBuilder
    limit: (count: number) => ConsentBuilder
}

function consentTable(): ConsentBuilder {
    // Called as a client method (the client relies on `this`).
    return (supabase as unknown as { from: (table: string) => ConsentBuilder }).from('driver_trip_location_consents')
}

type RpcClient = {
    rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message?: string } | null }>
}

export const driverTrackingApi = {
    /**
     * Resolves the agency job for this offer through driver_trip_agency_job.
     * Returns null for every refusal (not_found, not_assigned, job_not_active),
     * when the agency cannot take location, and on any failure.
     */
    async resolveAgencyJobId(offerId: string): Promise<string | null> {
        // Called as a client method (the client relies on `this`).
        const client = supabase as unknown as RpcClient
        try {
            const { data, error } = await client.rpc('driver_trip_agency_job', { p_offer_id: offerId })
            if (error) return null
            const envelope = (Array.isArray(data) ? data[0] : data) as
                | { ok?: unknown; job_id?: unknown; can_share_location?: unknown }
                | null
                | undefined
            if (!envelope || envelope.ok !== true || envelope.can_share_location !== true) return null
            return typeof envelope.job_id === 'string' && envelope.job_id ? envelope.job_id : null
        } catch (error) {
            logger.error('[driverTrackingApi] agency job lookup failed', error)
            return null
        }
    },

    /**
     * True when this trip has an open consent row. RLS limits rows to the signed-in driver's own trips.
     * Any failure reads as false: the page then shows sharing as off.
     */
    async hasActiveTripConsent(offerId: string): Promise<boolean> {
        try {
            const { data, error } = await consentTable().select('id').eq('job_id', offerId).is('ended_at', null).limit(1)
            return !error && Array.isArray(data) && data.length > 0
        } catch (error) {
            logger.error('[driverTrackingApi] consent lookup failed', error)
            return false
        }
    },

    /** Stores the driver's Allow for this trip. Returns false when it could not be saved. */
    async grantTripConsent(offerId: string, driverId: string): Promise<boolean> {
        try {
            const { error } = await consentTable().insert({ job_id: offerId, driver_id: driverId })
            if (error) logger.error('[driverTrackingApi] consent grant refused', error)
            return !error
        } catch (error) {
            logger.error('[driverTrackingApi] consent grant failed', error)
            return false
        }
    },

    /**
     * Closes this driver's consents that are older than 24 hours or whose trip has closed. The server writes each
     * closure to the consent audit log. Returns what was closed; never throws (a failure returns no rows).
     */
    async expireStaleTripConsents(): Promise<Array<{ jobId: string; reason: 'expired' | 'closed' }>> {
        try {
            const client = supabase as unknown as RpcClient
            const { data, error } = await client.rpc('driver_trip_location_consent_expire', {})
            if (error) {
                logger.error('[driverTrackingApi] consent expiry sweep refused', error)
                return []
            }
            if (!Array.isArray(data)) return []
            return data.flatMap((row: unknown) => {
                const r = row as { expired_job_id?: unknown; end_reason?: unknown }
                if (typeof r.expired_job_id !== 'string') return []
                if (r.end_reason !== 'expired' && r.end_reason !== 'closed') return []
                return [{ jobId: r.expired_job_id, reason: r.end_reason }]
            })
        } catch (error) {
            logger.error('[driverTrackingApi] consent expiry sweep failed', error)
            return []
        }
    },

    /** Ends the open consent for this trip (Stop, or the trip reached a terminal status). Never throws. */
    async endTripConsent(offerId: string, driverId: string): Promise<boolean> {
        try {
            const { error } = await consentTable()
                .update({ ended_at: new Date().toISOString() })
                .eq('job_id', offerId)
                .eq('driver_id', driverId)
                .is('ended_at', null)
            if (error) logger.error('[driverTrackingApi] consent end refused', error)
            return !error
        } catch (error) {
            logger.error('[driverTrackingApi] consent end failed', error)
            return false
        }
    },

    /** Sends one ping through tracking_ping_record; never throws. */
    async sendPing(agencyJobId: string, sample: PingSample): Promise<PingOutcome> {
        try {
            const result = await agencyTrackingApi.recordPing({
                jobId: agencyJobId,
                lat: sample.lat,
                lng: sample.lng,
                speedKmph: sample.speedKmph,
                recordedAt: sample.recordedAt,
            })
            if (result.ok) return { kind: 'ok' }
            return { kind: 'refused', code: result.error }
        } catch (error) {
            logger.error('[driverTrackingApi] ping failed', error)
            return { kind: 'error' }
        }
    },
}
