import { createElement } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Carton types (/management/cartons). Reads and writes through services/cartonsApi (the cloud
// `cartons` table when signed in, BOOK-13); these tests pin the page's own states and named controls.

const api = vi.hoisted(() => ({ getAll: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() }))

vi.mock('../services/cartonsApi', () => ({
    cartonsApi: { getAll: api.getAll, create: api.create, update: api.update, delete: api.delete },
}))
vi.mock('../stores/languageStore', () => ({
    useLanguageStore: () => ({ language: 'en' }),
}))

import CartonsPage from './CartonsPage'

function renderPage() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return render(
        createElement(
            QueryClientProvider,
            { client },
            createElement(MemoryRouter, null, createElement(CartonsPage)),
        ),
    )
}

afterEach(() => cleanup())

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
})
