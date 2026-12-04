import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ rpc: vi.fn() }))

vi.mock('../lib/supabase', () => ({
  supabase: { rpc: h.rpc },
}))

import { deliverDriverConsignment, listDriverTripConsignments } from './driverConsignmentApi'

beforeEach(() => {
  h.rpc.mockReset()
})

const deliverInput = {
  jobOfferId: 'offer-1',
  consignmentId: 'con-1',
  expectedVersion: 1,
  idempotencyKey: 'drv-dlv-abc',
  receivedBy: 'Suresh Kumar',
  condition: 'good' as const,
  note: null,
  deliveryCode: '4821',
}

describe('listDriverTripConsignments', () => {
  it('maps the trip read and never carries a delivery code or token', async () => {
    h.rpc.mockResolvedValue({
      data: {
        ok: true,
        consignments: [
          {
            consignment_id: 'con-1',
            gr_number: 'AGY/2026-27/000001',
            status: 'in_transit',
            version: 3,
            delivery_recorded: false,
            attempts_remaining: 4,
            locked_until: null,
            pickup_sites: [{ label: 'Okhla Warehouse', city: 'Delhi' }],
            drop_sites: [{ label: 'Pune Depot', city: 'Pune' }],
          },
        ],
      },
      error: null,
    })
    const result = await listDriverTripConsignments('offer-1')
    expect(h.rpc).toHaveBeenCalledWith('agency_driver_consignment_for_job', { p_job_offer_id: 'offer-1' })
    expect(result).toEqual({
      ok: true,
      consignments: [
        {
          consignmentId: 'con-1',
          grNumber: 'AGY/2026-27/000001',
          status: 'in_transit',
          version: 3,
          deliveryRecorded: false,
          attemptsRemaining: 4,
          lockedUntil: null,
          pickupSites: [{ label: 'Okhla Warehouse', city: 'Delhi' }],
          dropSites: [{ label: 'Pune Depot', city: 'Pune' }],
        },
      ],
    })
    expect(JSON.stringify(result)).not.toMatch(/delivery_code|tracking_token|qr_token/)
  })

  it('returns the typed refusal for a trip that is not assigned to the driver', async () => {
    h.rpc.mockResolvedValue({ data: { ok: false, error: 'not_assigned' }, error: null })
    const result = await listDriverTripConsignments('offer-1')
    expect(result).toEqual({ ok: false, error: 'not_assigned', message: expect.stringContaining('no longer assigned') })
  })

  it('shows a fixed message, never the raw server text, when the call fails', async () => {
    h.rpc.mockResolvedValue({ data: null, error: { message: 'relation "x" leaked detail' } })
    const result = await listDriverTripConsignments('offer-1')
    expect(result.ok).toBe(false)
    expect(JSON.stringify(result)).not.toContain('leaked detail')
  })
})

describe('deliverDriverConsignment', () => {
  it('sends the delivery with the idempotency key and the receiver code, and maps success', async () => {
    h.rpc.mockResolvedValue({ data: { ok: true, status: 'delivered', version: 2, code_confirmed: true }, error: null })
    const result = await deliverDriverConsignment(deliverInput)
    expect(h.rpc).toHaveBeenCalledWith('agency_driver_consignment_deliver', {
      p_job_offer_id: 'offer-1',
      p_consignment_id: 'con-1',
      p_expected_version: 1,
      p_idempotency_key: 'drv-dlv-abc',
      p_received_by: 'Suresh Kumar',
      p_condition: 'good',
      p_note: null,
      p_delivery_code: '4821',
    })
    expect(result).toEqual({ ok: true, replay: false, status: 'delivered', version: 2, codeConfirmed: true })
  })

  it('sends no code as null, so the delivery is recorded as not confirmed', async () => {
    h.rpc.mockResolvedValue({ data: { ok: true, status: 'delivered', version: 2, code_confirmed: false }, error: null })
    await deliverDriverConsignment({ ...deliverInput, deliveryCode: null, condition: 'damaged', note: 'Torn bags' })
    expect(h.rpc.mock.calls[0][1]).toMatchObject({ p_delivery_code: null, p_condition: 'damaged', p_note: 'Torn bags' })
  })

  it('reports a wrong code with the attempts left', async () => {
    h.rpc.mockResolvedValue({ data: { ok: false, error: 'code_incorrect', attempts_remaining: 3 }, error: null })
    const result = await deliverDriverConsignment(deliverInput)
    expect(result).toMatchObject({ ok: false, error: 'code_incorrect', attemptsRemaining: 3 })
    expect(result.ok === false && result.message).toContain('3 tries left')
  })

  it('reports the lockout with its end time', async () => {
    h.rpc.mockResolvedValue({
      data: { ok: false, error: 'code_locked', locked_until: '2026-12-08T10:15:00Z' },
      error: null,
    })
    const result = await deliverDriverConsignment(deliverInput)
    expect(result).toMatchObject({ ok: false, error: 'code_locked', lockedUntil: '2026-12-08T10:15:00Z' })
  })

  it('returns an unknown server code as the fixed fallback, never the raw text', async () => {
    h.rpc.mockResolvedValue({ data: { ok: false, error: 'SQL: something internal' }, error: null })
    const result = await deliverDriverConsignment(deliverInput)
    expect(result.ok).toBe(false)
    expect(result.ok === false && result.error).toBe('unknown')
    expect(JSON.stringify(result)).not.toContain('internal')
  })

  it('treats a dropped connection as a retryable failure', async () => {
    h.rpc.mockRejectedValue(new TypeError('Failed to fetch'))
    const result = await deliverDriverConsignment(deliverInput)
    expect(result).toMatchObject({ ok: false, error: 'unknown' })
    expect(result.ok === false && result.message).toContain('Check your connection')
  })
})
