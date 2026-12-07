import { createElement } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Carton types (/management/cartons). Reads and writes through services/cartonsApi (the cloud
// `cartons` table when signed in, BOOK-13); these tests pin the page's own states and named controls.

const api = vi.hoisted(() => ({ getAll: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() }))

const env = vi.hoisted(() => ({ cloud: false }))
const session = vi.hoisted(() => ({ userId: 'user-1', authMode: 'supabase' as 'supabase' | 'local' }))
vi.mock('../services/cartonsApi', () => ({
    cartonsApi: { getAll: api.getAll, create: api.create, update: api.update, delete: api.delete },
    usesCloudCartons: () => env.cloud && session.authMode !== 'local',
}))
vi.mock('../stores/languageStore', () => ({
    useLanguageStore: () => ({ language: 'en' }),
}))
vi.mock('../lib/supabase', () => ({
    get isSupabaseConfigured() { return env.cloud },
}))
vi.mock('../stores/authStore', () => ({
    useAuthStore: () => ({ user: { id: session.userId }, authMode: session.authMode }),
}))
const device = vi.hoisted(() => ({ find: vi.fn(), copy: vi.fn() }))
vi.mock('../lib/deviceCartonImport', () => ({
    findDeviceCartonsToCopy: device.find,
    copyDeviceCartons: device.copy,
}))
vi.mock('../services/localApi', () => ({ cartonsLocalApi: { getAll: vi.fn() } }))

import CartonsPage from './CartonsPage'

function renderPage(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
    return render(
        createElement(
            QueryClientProvider,
            { client },
            createElement(MemoryRouter, null, createElement(CartonsPage)),
        ),
    )
}

afterEach(() => {
    cleanup()
    env.cloud = false
    session.userId = 'user-1'
    session.authMode = 'supabase'
    device.find.mockReset()
    device.copy.mockReset()
})

describe('CartonsPage', () => {
    it('renders the heading and named primary controls', async () => {
        api.getAll.mockResolvedValue([])
        renderPage()

        expect(screen.getByRole('heading', { name: 'Carton Types' })).toBeTruthy()
        expect(screen.getByRole('button', { name: 'Back to management' })).toBeTruthy()
        expect(screen.getByRole('button', { name: 'Add carton' })).toBeTruthy()
        expect(screen.getByLabelText('Search cartons...')).toBeTruthy()
        expect(await screen.findByText('No carton types found')).toBeTruthy()
    })

    it('shows the loading state while cartons are fetched', () => {
        api.getAll.mockReturnValue(new Promise(() => {}))
        renderPage()

        expect(screen.getByText('Loading carton data...')).toBeTruthy()
    })

    it('shows an error state when cartons fail to load', async () => {
        api.getAll.mockRejectedValue(new Error('storage unavailable'))
        renderPage()

        expect(await screen.findByText('Failed to load cartons')).toBeTruthy()
    })

    it('lists built-in cartons read-only and lets the user edit their own (BOOK-13)', async () => {
        api.getAll.mockResolvedValue([
            { id: 'ref-1', name: 'Small Box', length: 30, width: 25, height: 20, weight: 5, fragile: false, stackable: true, created_by: null },
            { id: 'own-1', name: 'Fan carton', length: 60, width: 60, height: 20, weight: 7, fragile: false, stackable: true, created_by: 'user-1' },
        ])
        renderPage()

        expect(await screen.findByText('Fan carton')).toBeTruthy()
        expect(screen.getByText('Small Box')).toBeTruthy()
        expect(screen.getByText('Built-in')).toBeTruthy()
        expect(screen.queryByRole('button', { name: 'Edit Small Box' })).toBeNull()
        expect(screen.queryByRole('button', { name: 'Delete Small Box' })).toBeNull()
        expect(screen.getByRole('button', { name: 'Edit Fan carton' })).toBeTruthy()
        expect(screen.getByRole('button', { name: 'Delete Fan carton' })).toBeTruthy()
    })

    it('shows the carton volume in cubic metres as m³, not a garbled byte (BOOK-26)', async () => {
        api.getAll.mockResolvedValue([
            { id: 'own-1', name: 'Fan carton', length: 60, width: 60, height: 20, weight: 7, fragile: false, stackable: true, created_by: 'user-1' },
        ])
        renderPage()

        expect(await screen.findByText('0.072 m³')).toBeTruthy()
        expect(document.body.textContent).not.toContain('\uFFFD')
    })

    it('offers to copy cartons saved on this device to the account and copies them on click', async () => {
        env.cloud = true
        api.getAll.mockResolvedValue([])
        const saved = [
            { id: 'd1', name: 'Fan carton', length: 60, width: 60, height: 20, weight: 7, fragile: false, stackable: true },
            { id: 'd2', name: 'Cooler box', length: 80, width: 50, height: 60, weight: 12, fragile: true, stackable: false },
        ]
        device.find.mockResolvedValueOnce(saved).mockResolvedValue([])
        device.copy.mockResolvedValue(2)
        renderPage()

        const offer = await screen.findByRole('button', { name: 'Copy 2 cartons saved on this device to your account' })
        expect(device.find.mock.calls[0][0]).toMatchObject({ userId: 'user-1', cloud: [] })
        fireEvent.click(offer)
        await waitFor(() => expect(device.copy).toHaveBeenCalledTimes(1))
        expect(device.copy.mock.calls[0][0]).toEqual(saved)
        expect(device.copy.mock.calls[0][2]).toBe('user-1')
        await waitFor(() =>
            expect(screen.queryByRole('button', { name: 'Copy 2 cartons saved on this device to your account' })).toBeNull(),
        )
    })

    it('makes no offer when nothing is left to copy or there is no cloud backend', async () => {
        env.cloud = true
        api.getAll.mockResolvedValue([])
        device.find.mockResolvedValue([])
        renderPage()
        expect(await screen.findByText('No carton types found')).toBeTruthy()
        await waitFor(() => expect(device.find).toHaveBeenCalled())
        expect(screen.queryByRole('button', { name: /saved on this device/ })).toBeNull()
        cleanup()

        env.cloud = false
        device.find.mockClear()
        renderPage()
        expect(await screen.findByText('No carton types found')).toBeTruthy()
        expect(device.find).not.toHaveBeenCalled()
    })

    it("never shows one user's cached cartons to the next user signed in on the same app (cache keyed by user)", async () => {
        env.cloud = true
        device.find.mockResolvedValue([])
        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
        api.getAll.mockResolvedValue([
            { id: 'own-a', name: 'User A carton', length: 60, width: 60, height: 20, weight: 7, fragile: false, stackable: true, created_by: 'user-1' },
        ])
        renderPage(client)
        expect(await screen.findByText('User A carton')).toBeTruthy()
        cleanup()

        session.userId = 'user-2'
        api.getAll.mockReturnValue(new Promise(() => {}))
        renderPage(client)
        expect(screen.queryByText('User A carton')).toBeNull()
        expect(screen.getByText('Loading carton data...')).toBeTruthy()
    })

    it('a session signed in on this device only gets no offer to copy device cartons to a cloud account', async () => {
        env.cloud = true
        session.authMode = 'local'
        api.getAll.mockResolvedValue([])
        device.find.mockResolvedValue([{ id: 'd1', name: 'Fan carton', length: 60, width: 60, height: 20, weight: 7, fragile: false, stackable: true }])
        renderPage()
        expect(await screen.findByText('No carton types found')).toBeTruthy()
        expect(device.find).not.toHaveBeenCalled()
    })
})
