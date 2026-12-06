import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ rpc: vi.fn() }))

vi.mock('../lib/supabase', () => ({
  supabase: { rpc: h.rpc },
}))

import { getTripCodes } from './agencyTripCodesApi'
import { UserFacingError } from '../utils/userFacingError'

// OPS-2: the dispatcher reads the driver offer's pickup / delivery OTPs of an own-load job
// (agency_job_trip_otps, 20261210051000).

beforeEach(() => {
  h.rpc.mockReset()
})

describe('getTripCodes', () => {
  it('calls the RPC with the job id and maps a ready reply', async () => {
    h.rpc.mockResolvedValue({
      data: {
        ok: true,
        state: 'ready',
        offer_id: 'offer-1',
        offer_status: 'accepted',
        pickup_otp: '0427',
        delivery_otp: '9150',
        pickup_verified: false,
        pickup_locked_until: null,
        delivery_locked_until: null,
      },
      error: null,
    })
    const r = await getTripCodes('job-1')
    expect(h.rpc).toHaveBeenCalledWith('agency_job_trip_otps', { p_job_id: 'job-1' })
    expect(r).toEqual({
      state: 'ready',
      offerStatus: 'accepted',
      pickupOtp: '0427',
      deliveryOtp: '9150',
      pickupVerified: false,
      pickupLockedUntil: null,
      deliveryLockedUntil: null,
    })
  })

  it('maps no_driver_offer and customer_holds_codes to their own states, with no codes', async () => {
    h.rpc.mockResolvedValueOnce({ data: { ok: true, state: 'no_driver_offer', pickup_otp: null, delivery_otp: null }, error: null })
    expect(await getTripCodes('job-1')).toEqual({ state: 'no_driver_offer' })
    h.rpc.mockResolvedValueOnce({ data: { ok: false, error: 'customer_holds_codes' }, error: null })
    expect(await getTripCodes('job-1')).toEqual({ state: 'customer_holds_codes' })
  })

  it('treats a ready reply without two 4-digit codes as a failure', async () => {
    h.rpc.mockResolvedValue({ data: { ok: true, state: 'ready', pickup_otp: '12', delivery_otp: null }, error: null })
    await expect(getTripCodes('job-1')).rejects.toThrow('Could not load the trip codes. Try again.')
  })

  it('maps the server refusals to approved messages and anything else to a generic one', async () => {
    h.rpc.mockResolvedValueOnce({ data: null, error: { message: 'Job not found or access denied.' } })
    await expect(getTripCodes('job-1')).rejects.toThrow('This job is not in your agency, or it no longer exists.')
    h.rpc.mockResolvedValueOnce({ data: null, error: { message: 'Your access scope does not allow this action.' } })
    await expect(getTripCodes('job-1')).rejects.toThrow('Only the agency owner or a dispatcher can see trip codes.')
    h.rpc.mockResolvedValueOnce({ data: null, error: { message: 'relation "x" does not exist' } })
    const err = await getTripCodes('job-1').catch((e) => e)
    expect(err).toBeInstanceOf(UserFacingError)
    expect(err.message).toBe('Could not load the trip codes. Try again.')
  })
})
