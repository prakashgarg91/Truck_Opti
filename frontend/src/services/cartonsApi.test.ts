import { afterEach, describe, expect, it, vi } from 'vitest'

// BOOK-13: a signed-in user's carton types live in the cloud `cartons` table when the app has a
// cloud backend; the device-only store is used only when there is none.

const cloud = { getAll: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() }
const local = { getAll: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() }

vi.mock('./supabaseApi', () => ({ cartonsSupabaseApi: cloud }))
vi.mock('./localApi', () => ({ cartonsLocalApi: local }))

afterEach(() => {
    vi.resetModules()
    vi.doUnmock('../lib/supabase')
})

describe('cartonsApi', () => {
    it('uses the cloud cartons table when a cloud backend is configured', async () => {
        vi.doMock('../lib/supabase', () => ({ isSupabaseConfigured: true }))
        const { cartonsApi } = await import('./cartonsApi')
        expect(cartonsApi).toBe(cloud)
    })

    it('falls back to the device store when there is no cloud backend', async () => {
        vi.doMock('../lib/supabase', () => ({ isSupabaseConfigured: false }))
        const { cartonsApi } = await import('./cartonsApi')
        expect(cartonsApi).toBe(local)
    })
})
