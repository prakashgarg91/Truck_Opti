import { afterEach, describe, expect, it, vi } from 'vitest'

// BOOK-13: a signed-in user's carton types live in the cloud `cartons` table when the app has a
// cloud backend; the device-only store is used when there is none, and for a session signed in
// on this device only (authMode 'local', /local-start), which has no cloud account.

const cloud = { getAll: vi.fn(), getById: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() }
const local = { getAll: vi.fn(), getById: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() }
const auth = vi.hoisted(() => ({ authMode: 'supabase' as 'supabase' | 'local' }))

vi.mock('./supabaseApi', () => ({ cartonsSupabaseApi: cloud }))
vi.mock('./localApi', () => ({ cartonsLocalApi: local }))
vi.mock('../stores/authStore', () => ({ useAuthStore: { getState: () => auth } }))

afterEach(() => {
    vi.resetModules()
    vi.doUnmock('../lib/supabase')
    auth.authMode = 'supabase'
    for (const api of [cloud, local]) for (const fn of Object.values(api)) fn.mockReset()
})

describe('cartonsApi', () => {
    it('uses the cloud cartons table when a cloud backend is configured', async () => {
        vi.doMock('../lib/supabase', () => ({ isSupabaseConfigured: true }))
        const { cartonsApi } = await import('./cartonsApi')
        cloud.getAll.mockResolvedValue(['cloud'])
        await expect(cartonsApi.getAll()).resolves.toEqual(['cloud'])
        expect(local.getAll).not.toHaveBeenCalled()
    })

    it('falls back to the device store when there is no cloud backend', async () => {
        vi.doMock('../lib/supabase', () => ({ isSupabaseConfigured: false }))
        const { cartonsApi } = await import('./cartonsApi')
        local.getAll.mockResolvedValue(['device'])
        await expect(cartonsApi.getAll()).resolves.toEqual(['device'])
        expect(cloud.getAll).not.toHaveBeenCalled()
    })

    it('keeps a local (device) session on the device store even with a cloud backend', async () => {
        vi.doMock('../lib/supabase', () => ({ isSupabaseConfigured: true }))
        const { cartonsApi } = await import('./cartonsApi')
        auth.authMode = 'local'
        local.getAll.mockResolvedValue(['device'])
        await cartonsApi.getAll()
        await cartonsApi.create({ name: 'Box' } as never)
        await cartonsApi.update('c1', { name: 'Box 2' })
        await cartonsApi.delete('c1')
        expect(local.getAll).toHaveBeenCalled()
        expect(local.create).toHaveBeenCalledWith({ name: 'Box' })
        expect(local.update).toHaveBeenCalledWith('c1', { name: 'Box 2' })
        expect(local.delete).toHaveBeenCalledWith('c1')
        for (const fn of Object.values(cloud)) expect(fn).not.toHaveBeenCalled()
    })

    it('decides per call, so signing in to the cloud after a local session switches back', async () => {
        vi.doMock('../lib/supabase', () => ({ isSupabaseConfigured: true }))
        const { cartonsApi, usesCloudCartons } = await import('./cartonsApi')
        auth.authMode = 'local'
        expect(usesCloudCartons()).toBe(false)
        auth.authMode = 'supabase'
        expect(usesCloudCartons()).toBe(true)
        await cartonsApi.getAll()
        expect(cloud.getAll).toHaveBeenCalled()
    })
})
