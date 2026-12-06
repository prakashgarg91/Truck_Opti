import { supabase } from '../lib/supabase'
import { UserFacingError } from '../utils/userFacingError'

/**
 * OPS-2: the pickup and delivery OTPs of an agency job's live driver offer, for the agency owner or a
 * dispatcher (agency_job_trip_otps, supabase/migrations/20261210051000_agency_trip_otps.sql). The driver
 * enters them in the app to start and to finish the trip. These are NOT the receiver's LR delivery code
 * from the public tracking link (agency_consignments.delivery_code), which proves the LR's delivery.
 *
 * A customer-booked job answers customer_holds_codes: the customer gives those codes from their tracking page.
 */
export type TripCodes =
    | {
          state: 'ready'
          offerStatus: string
          pickupOtp: string
          deliveryOtp: string
          pickupVerified: boolean
          pickupLockedUntil: string | null
          deliveryLockedUntil: string | null
      }
    | { state: 'no_driver_offer' }
    | { state: 'customer_holds_codes' }

const GENERIC = 'Could not load the trip codes. Try again.'

const REFUSALS: Readonly<Record<string, string>> = Object.freeze({
    'Job not found or access denied.': 'This job is not in your agency, or it no longer exists.',
    'Your access scope does not allow this action.': 'Only the agency owner or a dispatcher can see trip codes.',
    'Trip codes are not shown to the driver of the trip.': 'Trip codes are not shown to the driver of the trip.',
    'Agency approval is required.': 'Agency approval is required.',
    'No agency profile found for this account.': 'No agency profile found for this account.',
})

const OTP = /^[0-9]{4}$/
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)

export async function getTripCodes(jobId: string): Promise<TripCodes> {
    const { data, error } = await supabase.rpc('agency_job_trip_otps', { p_job_id: jobId })
    if (error) {
        const message = (error as { message?: unknown }).message
        throw new UserFacingError(typeof message === 'string' && REFUSALS[message] ? REFUSALS[message] : GENERIC)
    }
    const r = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null
    if (r && r.ok === false && r.error === 'customer_holds_codes') return { state: 'customer_holds_codes' }
    if (r && r.ok === true && r.state === 'no_driver_offer') return { state: 'no_driver_offer' }
    if (r && r.ok === true && r.state === 'ready') {
        const pickupOtp = str(r.pickup_otp)
        const deliveryOtp = str(r.delivery_otp)
        if (pickupOtp && deliveryOtp && OTP.test(pickupOtp) && OTP.test(deliveryOtp)) {
            return {
                state: 'ready',
                offerStatus: str(r.offer_status) ?? '',
                pickupOtp,
                deliveryOtp,
                pickupVerified: r.pickup_verified === true,
                pickupLockedUntil: str(r.pickup_locked_until),
                deliveryLockedUntil: str(r.delivery_locked_until),
            }
        }
    }
    throw new UserFacingError(GENERIC)
}
