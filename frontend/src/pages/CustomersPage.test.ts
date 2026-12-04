import { createElement } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Customer directory (/management/customers): heading, primary controls with
// accessible names, and the loading, empty and error states. Service boundary mocked.

const api = vi.hoisted(() => ({ getAll: vi.fn() }))

vi.mock('../services/supabaseApi', () => ({
    customersSupabaseApi: { getAll: api.getAll, getOwnPan: vi.fn().mockResolvedValue(null), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
}))
vi.mock('../stores/authStore', () => ({
    useAuthStore: () => ({ user: { id: 'user-1' } }),
}))
vi.mock('../stores/languageStore', () => ({
    useLanguageStore: () => ({ language: 'en' }),
}))

import CustomersPage from './CustomersPage'

function renderPage() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return render(
        createElement(
            QueryClientProvider,
            { client },
            createElement(MemoryRouter, null, createElement(CustomersPage)),
        ),
    )
}

afterEach(() => cleanup())

describe('CustomersPage', () => {
    it('renders the heading and named primary controls', async () => {
        api.getAll.mockResolvedValue([])
        renderPage()

        expect(screen.getByRole('heading', { name: 'Customers' })).toBeTruthy()
        expect(screen.getByRole('button', { name: 'Back to management' })).toBeTruthy()
        expect(screen.getByRole('button', { name: 'Add customer' })).toBeTruthy()
        expect(screen.getByLabelText('Search customers...')).toBeTruthy()
        expect(await screen.findByText('No customers found')).toBeTruthy()
    })

    it('shows the loading state while the directory is fetched', () => {
        api.getAll.mockReturnValue(new Promise(() => {}))
        renderPage()

        expect(screen.getByText('Loading customer directory...')).toBeTruthy()
    })

    it('shows an error state when the directory fails to load', async () => {
        api.getAll.mockRejectedValue(new Error('network down'))
        renderPage()

        expect(await screen.findByText('Failed to load customers')).toBeTruthy()
    })
})
