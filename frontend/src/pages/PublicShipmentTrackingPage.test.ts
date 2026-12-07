import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// BOOK-12: the shipment tracking link /s/<token> opens signed out and shows only safe fields.

const track = vi.hoisted(() => vi.fn())
vi.mock('../services/publicShipmentTrackingApi', () => ({ publicShipmentTrackingApi: { track } }))
vi.mock('../services/publicTrackingApi', () => ({ publicTrackingApi: { track: vi.fn() } }))
vi.mock('../utils/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))

import PublicShipmentTrackingPage from './PublicShipmentTrackingPage'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const TOKEN = 'ef'.repeat(32)
let root: Root | null = null
let container: HTMLElement | null = null

async function mount(path = `/s/${TOKEN}`) {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(
            createElement(
                MemoryRouter,
                { initialEntries: [path] },
                createElement(Routes, null, createElement(Route, { path: '/s/:token', element: createElement(PublicShipmentTrackingPage) }))
            )
        )
        await new Promise((r) => setTimeout(r, 0))
    })
    return container
}

const q = (sel: string) => (container as HTMLElement).querySelector(sel)

beforeEach(() => vi.clearAllMocks())
afterEach(async () => {
    if (root) await act(async () => root!.unmount())
    root = null
    container?.remove()
    container = null
})

const tracking = (overrides: Record<string, unknown> = {}) => ({
    reference: 'SHP-2026-0001',
    origin: 'Delhi',
    destination: 'Jaipur',
    pickupDate: '2026-12-08',
    status: 'in_transit',
    driverAssigned: true,
    updatedAt: '2026-12-08T09:00:00Z',
    events: [
        { status: 'booked', at: '2026-12-07T04:30:00Z' },
        { status: 'driver_assigned', at: '2026-12-07T09:00:00Z' },
        { status: 'in_transit', at: '2026-12-08T09:00:00Z' },
    ],
    ...overrides,
})

describe('PublicShipmentTrackingPage', () => {
    it('shows the reference, route, status and the steps reached with IST times', async () => {
        track.mockResolvedValue({ ok: true, tracking: tracking() })
        await mount()
        expect(track).toHaveBeenCalledWith(TOKEN)
        expect(q('[data-testid="shipment-tracking-reference"]')?.textContent).toBe('SHP-2026-0001')
        expect(q('[data-testid="shipment-tracking-route"]')?.textContent).toBe('Delhi to Jaipur')
        expect(q('[data-testid="shipment-tracking-status"]')?.textContent).toBe('On the way')
        expect(q('[data-testid="shipment-tracking-step-driver_assigned"]')?.getAttribute('data-done')).toBe('true')
        expect(q('[data-testid="shipment-tracking-step-delivered"]')?.getAttribute('data-done')).toBe('false')
        expect(q('[data-testid="shipment-tracking-step-booked"]')?.textContent).toContain('10:00')
        expect(q('[data-testid="shipment-tracking-step-booked"]')?.textContent).toContain('IST')
    })

    it('keeps the link out of search engines while open', async () => {
        track.mockResolvedValue({ ok: true, tracking: tracking() })
        await mount()
        expect(document.head.querySelector('meta[name="robots"][data-public-tracking]')?.getAttribute('content')).toBe('noindex, nofollow')
    })

    it('says a driver is still being found while pending', async () => {
        track.mockResolvedValue({
            ok: true,
            tracking: tracking({ status: 'pending', driverAssigned: false, events: [{ status: 'booked', at: '2026-12-07T04:30:00Z' }] }),
        })
        await mount()
        expect(q('[data-testid="shipment-tracking-status"]')?.textContent).toBe('Booked, finding a driver')
    })

    it('shows a cancelled shipment as cancelled, without the remaining steps', async () => {
        track.mockResolvedValue({
            ok: true,
            tracking: tracking({
                status: 'cancelled',
                driverAssigned: false,
                events: [
                    { status: 'booked', at: '2026-12-07T04:30:00Z' },
                    { status: 'cancelled', at: '2026-12-07T06:00:00Z' },
                ],
            }),
        })
        await mount()
        expect(q('[data-testid="shipment-tracking-status"]')?.textContent).toBe('Cancelled')
        expect(q('[data-testid="shipment-tracking-step-delivered"]')).toBeNull()
    })

    it('says the link is not valid for an unknown token', async () => {
        track.mockResolvedValue({ ok: false, error: 'not_found' })
        await mount()
        expect(q('[data-testid="shipment-tracking-not-found"]')?.textContent).toContain('This tracking link is not valid')
    })

    it('offers a retry when tracking cannot be loaded, and retries', async () => {
        track.mockResolvedValueOnce({ ok: false, error: 'unavailable' }).mockResolvedValueOnce({ ok: true, tracking: tracking() })
        await mount()
        const retry = q('[data-testid="shipment-tracking-unavailable"] button') as HTMLButtonElement
        await act(async () => {
            retry.dispatchEvent(new MouseEvent('click', { bubbles: true }))
            await new Promise((r) => setTimeout(r, 0))
        })
        expect(track).toHaveBeenCalledTimes(2)
        expect(q('[data-testid="shipment-tracking-card"]')).not.toBeNull()
    })
})
