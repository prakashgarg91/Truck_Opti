import { beforeEach, describe, expect, it, vi } from 'vitest'

// BOOK-12: the shipment tracking link works signed out and shows only safe fields.

const rpcMock = vi.hoisted(() => vi.fn())

vi.mock('../lib/supabase', () => {
    const client: Record<string, unknown> = {}
    client.rpc = function (this: unknown, ...args: unknown[]) {
        if (this !== client) throw new TypeError('supabase.rpc called without its client as this')
        return rpcMock(...args)
    }
    return { supabase: client }
})

import { publicShipmentTrackingApi, shipmentTrackingUrl } from './publicShipmentTrackingApi'

const TOKEN = 'ef'.repeat(32)
const good = {
    ok: true,
    reference: 'SHP-2026-0001',
    origin: 'Delhi',
    destination: 'Jaipur',
    pickup_date: '2026-12-08',
    status: 'in_transit',
    driver_assigned: true,
    updated_at: '2026-12-08T09:00:00Z',
    events: [
        { status: 'booked', at: '2026-12-07T08:00:00Z' },
        { status: 'driver_assigned', at: '2026-12-07T09:00:00Z' },
        { status: 'in_transit', at: '2026-12-08T09:00:00Z' },
    ],
}

describe('publicShipmentTrackingApi.track', () => {
    beforeEach(() => vi.clearAllMocks())

    it('reads public_track_shipment with the token and returns the safe fields', async () => {
        rpcMock.mockResolvedValue({ data: good, error: null })
        const result = await publicShipmentTrackingApi.track(` ${TOKEN.toUpperCase()} `)
        expect(rpcMock).toHaveBeenCalledWith('public_track_shipment', { p_token: TOKEN })
        expect(result).toEqual({
            ok: true,
            tracking: {
                reference: 'SHP-2026-0001',
                origin: 'Delhi',
                destination: 'Jaipur',
                pickupDate: '2026-12-08',
                status: 'in_transit',
                driverAssigned: true,
                updatedAt: '2026-12-08T09:00:00Z',
                events: good.events,
            },
        })
    })

    it('answers not_found for a malformed token without calling the server', async () => {
        expect(await publicShipmentTrackingApi.track('nope')).toEqual({ ok: false, error: 'not_found' })
        expect(rpcMock).not.toHaveBeenCalled()
    })

    it('passes not_found through and treats errors or odd answers as unavailable', async () => {
        rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'not_found' }, error: null })
        expect(await publicShipmentTrackingApi.track(TOKEN)).toEqual({ ok: false, error: 'not_found' })
        rpcMock.mockResolvedValueOnce({ data: null, error: { message: 'boom' } })
        expect(await publicShipmentTrackingApi.track(TOKEN)).toEqual({ ok: false, error: 'unavailable' })
        rpcMock.mockResolvedValueOnce({ data: { ...good, status: 'teleported' }, error: null })
        expect(await publicShipmentTrackingApi.track(TOKEN)).toEqual({ ok: false, error: 'unavailable' })
        rpcMock.mockResolvedValueOnce({ data: { ...good, events: [{ status: 'booked', at: 'never' }] }, error: null })
        expect(await publicShipmentTrackingApi.track(TOKEN)).toEqual({ ok: false, error: 'unavailable' })
    })
})

describe('publicShipmentTrackingApi.link', () => {
    beforeEach(() => vi.clearAllMocks())

    it('asks shipment_tracking_link for the owner token and builds the /s/ link', async () => {
        rpcMock.mockResolvedValue({ data: { ok: true, tracking_token: TOKEN }, error: null })
        const url = await publicShipmentTrackingApi.link('ship-uuid-1', 'https://app.example')
        expect(rpcMock).toHaveBeenCalledWith('shipment_tracking_link', { p_shipment_id: 'ship-uuid-1' })
        expect(url).toBe(`https://app.example/s/${TOKEN}`)
    })

    it('returns null when the link cannot be made, never the sign-in page', async () => {
        rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'not_found' }, error: null })
        expect(await publicShipmentTrackingApi.link('x', 'https://app.example')).toBeNull()
        rpcMock.mockResolvedValueOnce({ data: null, error: { message: 'down' } })
        expect(await publicShipmentTrackingApi.link('x', 'https://app.example')).toBeNull()
        rpcMock.mockResolvedValueOnce({ data: { ok: true, tracking_token: 'short' }, error: null })
        expect(await publicShipmentTrackingApi.link('x', 'https://app.example')).toBeNull()
    })

    it('shipmentTrackingUrl puts the token under /s/', () => {
        expect(shipmentTrackingUrl(TOKEN, 'https://app.example/')).toBe(`https://app.example/s/${TOKEN}`)
    })
})
