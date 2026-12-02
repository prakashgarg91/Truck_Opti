import { createElement } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Carton types (/management/cartons). Reads the device-only localApi store (gap G1);
// these tests pin the page's own states and named controls, not the data source choice.

const api = vi.hoisted(() => ({ getAll: vi.fn() }))

vi.mock('../services/localApi', () => ({
    cartonsLocalApi: { getAll: api.getAll, create: vi.fn(), update: vi.fn(), delete: vi.fn(), seed: vi.fn() },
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
})
