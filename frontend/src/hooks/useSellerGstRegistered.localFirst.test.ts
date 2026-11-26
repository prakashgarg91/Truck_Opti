import { describe, expect, it, vi } from 'vitest'

// Local-first regression (TO-124 capability model): with no backend configured,
// the seller-GST probe must reject WITHOUT issuing a request, so the hook lands
// in the error state and screens show the unknown-tax copy instead of logging a
// dead-fetch console error (the CI public smoke counts console errors on /pricing).
const rpcMock = vi.hoisted(() => vi.fn())

vi.mock('../lib/supabase', () => ({
    supabase: { rpc: rpcMock },
    isSupabaseConfigured: false,
}))

import { fetchSellerGstRegistered, taxModeOf } from './useSellerGstRegistered'

describe('fetchSellerGstRegistered in local-first mode (no backend configured)', () => {
    it('rejects without touching the client', async () => {
        await expect(fetchSellerGstRegistered()).rejects.toThrow('configured backend')
        expect(rpcMock).not.toHaveBeenCalled()
    })

    it('maps the refusal to the unknown tax mode, never a guessed flag', () => {
        expect(taxModeOf({ status: 'error', registered: null })).toBe('unknown')
    })
})
