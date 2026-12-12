import { beforeEach, describe, expect, it, vi } from 'vitest'

const rpc = vi.fn()
const maybeSingle = vi.fn()
const eq = vi.fn(() => ({ maybeSingle }))
const select = vi.fn(() => ({ eq }))
const from = vi.fn(() => ({ select }))

vi.mock('../lib/supabase', () => ({
  supabase: {
    rpc: (...args: unknown[]) => rpc(...args),
    from: (...args: unknown[]) => (from as (...a: unknown[]) => unknown)(...args),
  },
}))

import { getDetentionTerms, readDetention, setDetentionTerms, setStopTimes } from './agencyDetentionApi'

beforeEach(() => {
  rpc.mockReset()
  maybeSingle.mockReset()
})

describe('agencyDetentionApi (#136)', () => {
  it('reads the stop times and the client terms', async () => {
    rpc.mockResolvedValue({
      data: {
        ok: true, version: 3,
        pickup_arrived_at: '2026-12-12T08:00:00+05:30', pickup_released_at: null,
        drop_arrived_at: null, drop_released_at: null,
        client_name: 'Acme', free_hours: 4, rate_paise: 50000, rate_unit: 'hour',
      },
      error: null,
    })
    const read = await readDetention('c1')
    expect(rpc).toHaveBeenCalledWith('agency_consignment_detention_read', { p_consignment_id: 'c1' })
    expect(read).toEqual({
      version: 3,
      pickup: { arrivedAt: '2026-12-12T08:00:00+05:30', releasedAt: null },
      drop: { arrivedAt: null, releasedAt: null },
      clientName: 'Acme',
      terms: { freeHours: 4, ratePaise: 50000, unit: 'hour' },
    })
  })

  it('reads no terms when the client has none', async () => {
    rpc.mockResolvedValue({ data: { ok: true, version: 1, free_hours: null, rate_paise: null, rate_unit: null }, error: null })
    expect((await readDetention('c1')).terms).toBeNull()
  })

  it('saves stop times and maps refusals to plain words', async () => {
    rpc.mockResolvedValueOnce({ data: { ok: true, version: 4 }, error: null })
    const args = { consignmentId: 'c1', stop: 'drop' as const, arrivedAt: 'a', releasedAt: null, expectedVersion: 3 }
    expect(await setStopTimes(args)).toEqual({ ok: true, version: 4 })
    expect(rpc).toHaveBeenCalledWith('agency_consignment_set_stop_times', {
      p_consignment_id: 'c1', p_stop: 'drop', p_arrived_at: 'a', p_released_at: null, p_expected_version: 3,
    })
    rpc.mockResolvedValueOnce({ data: { ok: false, error: 'version_conflict', current_version: 5 }, error: null })
    expect(await setStopTimes(args)).toMatchObject({ ok: false, error: 'version_conflict', currentVersion: 5 })
    rpc.mockResolvedValueOnce({ data: { ok: false, error: 'invalid_times' }, error: null })
    expect(await setStopTimes(args)).toMatchObject({ ok: false, message: expect.stringMatching(/Check the times/) })
  })

  it('throws a plain message when the call fails', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'boom' } })
    await expect(readDetention('c1')).rejects.toThrow('Failed to load the stop times.')
  })

  it('reads and saves client terms, passing the server reason through', async () => {
    maybeSingle.mockResolvedValue({
      data: { id: 'a1', detention_free_hours: '2.5', detention_rate_paise: 100000, detention_rate_unit: 'day' },
      error: null,
    })
    expect(await getDetentionTerms('a1')).toEqual({ freeHours: 2.5, ratePaise: 100000, unit: 'day' })

    rpc.mockResolvedValueOnce({ data: { ok: true }, error: null })
    await setDetentionTerms('a1', null)
    expect(rpc).toHaveBeenCalledWith('agency_client_set_detention', {
      p_agreement_id: 'a1', p_free_hours: null, p_rate_paise: null, p_rate_unit: null,
    })
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'Free hours must be between 0 and 72.' } })
    await expect(setDetentionTerms('a1', { freeHours: 80, ratePaise: 1, unit: 'hour' })).rejects.toThrow(
      'Free hours must be between 0 and 72.'
    )
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'secret internal detail' } })
    await expect(setDetentionTerms('a1', null)).rejects.toThrow('Failed to save the detention terms.')
  })
})
