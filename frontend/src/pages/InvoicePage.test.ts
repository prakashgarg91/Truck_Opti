import { createElement } from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

// GST invoice (/invoice/:shipmentId): loading, not-found and loaded states, plus the
// named Print control. The shipment service is mocked at its boundary.

const api = vi.hoisted(() => ({
    getById: vi.fn(),
    ensureDocumentNumbers: vi.fn(),
}))

vi.mock('../services/supabaseApi', () => ({
    shipmentsSupabaseApi: { getById: api.getById, ensureDocumentNumbers: api.ensureDocumentNumbers },
}))
vi.mock('../stores/authStore', () => ({
    useAuthStore: () => ({
        user: { id: 'user-1', user_metadata: { company: { name: 'Acme Logistics' } } },
    }),
}))

import InvoicePage from './InvoicePage'

const SHIPMENT = {
    id: 'row-1',
    shipment_id: 'SHP-1',
    origin: 'Mumbai',
    destination: 'Pune',
    total_weight: 1200,
    total_volume: 4.5,
    estimated_cost: 15000,
    invoice_number: 'INV-1001',
    lr_number: 'LR-1001',
}

function renderAt(path: string) {
    return render(
        createElement(
            MemoryRouter,
            { initialEntries: [path] },
            createElement(
                Routes,
                null,
                createElement(Route, { path: '/invoice/:shipmentId', element: createElement(InvoicePage) }),
            ),
        ),
    )
}

afterEach(() => cleanup())

describe('InvoicePage', () => {
    it('shows a loading placeholder with the invoice heading while the shipment loads', () => {
        api.getById.mockReturnValue(new Promise(() => {}))
        renderAt('/invoice/SHP-1')

        expect(screen.getByRole('heading', { name: 'GST Invoice' })).toBeTruthy()
    })

    it('shows the not-available state when the shipment does not exist', async () => {
        api.getById.mockResolvedValue(null)
        renderAt('/invoice/missing')

        expect(await screen.findByRole('heading', { name: 'N/A' })).toBeTruthy()
        expect(screen.getByRole('button', { name: 'Back' })).toBeTruthy()
    })

    it('does not issue a ₹0 or goods-value invoice before the freight is confirmed (BOOK-2)', async () => {
        api.getById.mockResolvedValue({ ...SHIPMENT, estimated_cost: null, estimated_value: 50000 })
        renderAt('/invoice/SHP-1')

        expect(await screen.findByText(/Price on confirmation/)).toBeTruthy()
        expect(screen.queryByRole('button', { name: 'Print' })).toBeNull()
        expect(document.body.textContent).not.toContain('₹')
        expect(screen.getByRole('button', { name: 'Back' })).toBeTruthy()
    })

    it('does not invoice a pre-#104 booking whose saved freight is only the goods value', async () => {
        api.getById.mockResolvedValue({ ...SHIPMENT, estimated_cost: 50000, estimated_value: 50000, truck_id: null })
        renderAt('/invoice/SHP-1')

        expect(await screen.findByText(/Price on confirmation/)).toBeTruthy()
        expect(screen.queryByRole('button', { name: 'Print' })).toBeNull()
    })

    it('renders the invoice with a named Print control and the invoice title', async () => {
        api.getById.mockResolvedValue(SHIPMENT)
        renderAt('/invoice/SHP-1')

        expect(await screen.findByRole('button', { name: 'Print' })).toBeTruthy()
        await waitFor(() => expect(document.title).toBe('Invoice INV-1001 - TruckOpti'))
        expect(api.ensureDocumentNumbers).not.toHaveBeenCalled()
    })

    it('keeps the items table in a horizontal scroll wrapper so it does not overflow phones', async () => {
        api.getById.mockResolvedValue(SHIPMENT)
        const { container } = renderAt('/invoice/SHP-1')
        await screen.findByRole('button', { name: 'Print' })
        const table = container.querySelector('table')
        expect(table).toBeTruthy()
        expect(table?.className).toContain('min-w-[480px]')
        expect(table?.parentElement?.className).toContain('overflow-x-auto')
    })
})
