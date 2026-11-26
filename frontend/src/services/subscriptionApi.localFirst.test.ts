import { beforeEach, describe, expect, it, vi } from 'vitest'

// Local-first regression (TO-124 capability model): with no backend configured,
// pricing-plan reads must refuse WITHOUT issuing a request, so public pages
// render their display-price fallback instead of logging dead-fetch console
// errors (the CI public smoke counts console errors on /pricing).
const fromMock = vi.hoisted(() => vi.fn())

vi.mock('../lib/supabase', () => ({
    supabase: { from: fromMock },
    isSupabaseConfigured: false,
}))

import { subscriptionPlansApi } from './subscriptionApi'

describe('subscriptionPlansApi in local-first mode (no backend configured)', () => {
    beforeEach(() => {
        vi.clearAllMocks()
    })

    it('getAll rejects without touching the client', async () => {
        await expect(subscriptionPlansApi.getAll()).rejects.toThrow('configured backend')
        expect(fromMock).not.toHaveBeenCalled()
    })

    it('getByTier falls back to the display plan without touching the client', async () => {
        const plan = await subscriptionPlansApi.getByTier('starter')
        expect(fromMock).not.toHaveBeenCalled()
        expect(plan?.tier).toBe('starter')
    })
})
