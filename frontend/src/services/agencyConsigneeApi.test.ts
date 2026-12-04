import { beforeEach, describe, expect, it, vi } from 'vitest'

const rpcMock = vi.hoisted(() => vi.fn())

// The real SupabaseClient methods depend on `this`; these wrappers fail loudly unless the service
// calls rpc as a method, the same guard agencyConsignmentsApi.test.ts uses.
vi.mock('../lib/supabase', () => {
    const client: Record<string, unknown> = {}
    client.rpc = function (this: unknown, ...args: unknown[]) {
        if (this !== client) throw new TypeError('supabase.rpc called without its client as this')
        return rpcMock(...args)
    }
    return { supabase: client }
})

import { readConsignee, setConsignee } from './agencyConsignmentsApi'

describe('readConsignee', () => {
    beforeEach(() => rpcMock.mockReset())

    it('calls the reader RPC with the consignment id and returns the name and phone', async () => {
        rpcMock.mockResolvedValue({ data: { ok: true, consignee_name: 'Ravi Traders', consignee_phone: '+919820011122' }, error: null })
        const r = await readConsignee('c-1')
        expect(rpcMock).toHaveBeenCalledWith('agency_consignment_consignee_read', { p_consignment_id: 'c-1' })
        expect(r).toEqual({ ok: true, name: 'Ravi Traders', phone: '+919820011122' })
    })

    it('returns null for a consignee that is not named yet', async () => {
        rpcMock.mockResolvedValue({ data: { ok: true, consignee_name: null, consignee_phone: null }, error: null })
        expect(await readConsignee('c-1')).toEqual({ ok: true, name: null, phone: null })
    })

    it('maps a viewer refusal to forbidden_scope with a readable message', async () => {
        rpcMock.mockResolvedValue({ data: { ok: false, error: 'forbidden_scope' }, error: null })
        const r = await readConsignee('c-1')
        expect(r.ok).toBe(false)
        if (!r.ok) {
            expect(r.error).toBe('forbidden_scope')
            expect(r.message).toMatch(/does not allow/)
        }
    })

    it('maps an unknown refusal code to unknown with the fallback message', async () => {
        rpcMock.mockResolvedValue({ data: { ok: false, error: 'mystery' }, error: null })
        const r = await readConsignee('c-1')
        expect(r).toEqual({ ok: false, error: 'unknown', message: 'Failed to load the consignee' })
    })
})

describe('setConsignee', () => {
    beforeEach(() => rpcMock.mockReset())

    it('sends the name, phone and the version the caller read', async () => {
        rpcMock.mockResolvedValue({ data: { ok: true, version: 4 }, error: null })
        const r = await setConsignee({ consignmentId: 'c-1', name: 'Ravi', phone: '+919820011122', expectedVersion: 3 })
        expect(rpcMock).toHaveBeenCalledWith('agency_consignment_set_consignee', {
            p_consignment_id: 'c-1',
            p_consignee_name: 'Ravi',
            p_consignee_phone: '+919820011122',
            p_expected_version: 3,
        })
        expect(r).toEqual({ ok: true, version: 4 })
    })

    it('sends nulls when the consignee is cleared', async () => {
        rpcMock.mockResolvedValue({ data: { ok: true, version: 2 }, error: null })
        await setConsignee({ consignmentId: 'c-1', name: null, phone: null, expectedVersion: 1 })
        expect(rpcMock.mock.calls[0][1]).toMatchObject({ p_consignee_name: null, p_consignee_phone: null })
    })

    it('returns the current version on a stale edit, so the page can reload', async () => {
        rpcMock.mockResolvedValue({ data: { ok: false, error: 'version_conflict', current_version: 7 }, error: null })
        const r = await setConsignee({ consignmentId: 'c-1', name: 'Ravi', phone: null, expectedVersion: 3 })
        expect(r.ok).toBe(false)
        if (!r.ok) {
            expect(r.error).toBe('version_conflict')
            expect(r.currentVersion).toBe(7)
        }
    })

    it('explains a locked consignee and an invalid phone in plain words', async () => {
        rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'consignee_locked' }, error: null })
        const locked = await setConsignee({ consignmentId: 'c-1', name: null, phone: null, expectedVersion: 5 })
        expect(locked.ok === false && locked.message).toMatch(/until the goods are delivered/)

        rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'invalid_phone' }, error: null })
        const bad = await setConsignee({ consignmentId: 'c-1', name: null, phone: '12', expectedVersion: 5 })
        expect(bad.ok === false && bad.message).toMatch(/valid Indian mobile number/)
    })
})
