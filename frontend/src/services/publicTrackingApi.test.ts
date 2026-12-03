import { beforeEach, describe, expect, it, vi } from 'vitest'

const rpcMock = vi.hoisted(() => vi.fn())

vi.mock('../lib/supabase', () => {
    const client: Record<string, unknown> = {}
    client.rpc = function (this: unknown, ...args: unknown[]) {
        if (this !== client) throw new TypeError('supabase.rpc called without its client as this')
        return rpcMock(...args)
    }
    return { supabase: client }
})

import { normaliseTrackingToken, publicTrackingApi } from './publicTrackingApi'

const TOKEN = 'ab'.repeat(32)
const good = {
    ok: true,
    gr_number: 'AGY/2026-27/000001',
    status: 'in_transit',
    agency_name: 'Alpha Transport Pvt Ltd',
    updated_at: '2026-12-03T08:00:00Z',
    events: [
        { status: 'created', at: '2026-12-02T08:00:00Z' },
        { status: 'picked_up', at: '2026-12-02T10:00:00Z' },
        { status: 'in_transit', at: '2026-12-03T08:00:00Z' },
    ],
    delivery_code: '0427',
}

describe('publicTrackingApi', () => {
    beforeEach(() => vi.clearAllMocks())

    it('normalises a pasted token and rejects anything else', () => {
        expect(normaliseTrackingToken(`  ${TOKEN.toUpperCase()} `)).toBe(TOKEN)
        expect(normaliseTrackingToken('abc')).toBeNull()
        expect(normaliseTrackingToken(undefined)).toBeNull()
        expect(normaliseTrackingToken(`${TOKEN}0`)).toBeNull()
    })

    it('answers not_found without calling the server for a malformed token', async () => {
        expect(await publicTrackingApi.track('not-a-token')).toEqual({ ok: false, error: 'not_found' })
        expect(rpcMock).not.toHaveBeenCalled()
    })

    it('sends the normalised token and returns the parsed tracking', async () => {
        rpcMock.mockResolvedValue({ data: good, error: null })
        const result = await publicTrackingApi.track(TOKEN.toUpperCase())
        expect(rpcMock).toHaveBeenCalledWith('public_track_consignment', { p_token: TOKEN })
        expect(result).toEqual({
            ok: true,
            tracking: {
                grNumber: 'AGY/2026-27/000001',
                status: 'in_transit',
                agencyName: 'Alpha Transport Pvt Ltd',
                updatedAt: '2026-12-03T08:00:00Z',
                events: good.events,
                deliveryCode: '0427',
            },
        })
    })

    it('reads no delivery code after delivery, or from an older server that sends none', async () => {
        for (const code of [null, undefined]) {
            rpcMock.mockResolvedValueOnce({ data: { ...good, delivery_code: code }, error: null })
            const r = await publicTrackingApi.track(TOKEN)
            expect(r.ok && r.tracking.deliveryCode).toBe(null)
        }
    })

    it('passes not_found through and turns other refusals and errors into unavailable', async () => {
        rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'not_found' }, error: null })
        expect(await publicTrackingApi.track(TOKEN)).toEqual({ ok: false, error: 'not_found' })
        rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'boom' }, error: null })
        expect(await publicTrackingApi.track(TOKEN)).toEqual({ ok: false, error: 'unavailable' })
        rpcMock.mockResolvedValueOnce({ data: null, error: { message: 'network' } })
        expect(await publicTrackingApi.track(TOKEN)).toEqual({ ok: false, error: 'unavailable' })
    })

    it('refuses a malformed answer instead of showing part of it', async () => {
        for (const data of [
            { ...good, status: 'teleported' },
            { ...good, gr_number: 7 },
            { ...good, updated_at: 'yesterday' },
            { ...good, events: [{ status: 'created' }] },
            { ...good, events: 'none' },
            { ...good, delivery_code: '12345' },
            { ...good, delivery_code: 1234 },
            'ok',
        ]) {
            rpcMock.mockResolvedValueOnce({ data, error: null })
            expect(await publicTrackingApi.track(TOKEN)).toEqual({ ok: false, error: 'unavailable' })
        }
    })
})
