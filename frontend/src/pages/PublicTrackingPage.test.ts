import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const track = vi.hoisted(() => vi.fn())
vi.mock('../services/publicTrackingApi', () => ({ publicTrackingApi: { track } }))
vi.mock('../utils/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))

import PublicTrackingPage, { formatTrackingTime } from './PublicTrackingPage'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const TOKEN = 'cd'.repeat(32)
let root: Root | null = null
let container: HTMLElement | null = null

async function mount(path = `/t/${TOKEN}`) {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(
            createElement(
                MemoryRouter,
                { initialEntries: [path] },
                createElement(Routes, null, createElement(Route, { path: '/t/:token', element: createElement(PublicTrackingPage) }))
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
    grNumber: 'AGY/2026-27/000042',
    status: 'in_transit',
    agencyName: 'Alpha Transport Pvt Ltd',
    updatedAt: '2026-12-03T08:00:00Z',
    events: [
        { status: 'created', at: '2026-12-02T04:30:00Z' },
        { status: 'picked_up', at: '2026-12-02T10:00:00Z' },
        { status: 'in_transit', at: '2026-12-03T08:00:00Z' },
    ],
    deliveryCode: null,
    ...overrides,
})

describe('PublicTrackingPage', () => {
    it('shows the GR, status, transporter and the steps reached with IST times', async () => {
        track.mockResolvedValue({ ok: true, tracking: tracking() })
        await mount()
        expect(track).toHaveBeenCalledWith(TOKEN)
        expect(q('[data-testid="public-tracking-gr"]')?.textContent).toBe('AGY/2026-27/000042')
        expect(q('[data-testid="public-tracking-status"]')?.textContent).toBe('In transit')
        expect(q('[data-testid="public-tracking-agency"]')?.textContent).toBe('Alpha Transport Pvt Ltd')
        expect(q('[data-testid="public-tracking-step-picked_up"]')?.getAttribute('data-done')).toBe('true')
        expect(q('[data-testid="public-tracking-step-delivered"]')?.getAttribute('data-done')).toBe('false')
        expect(q('[data-testid="public-tracking-step-created"]')?.textContent).toContain('10:00')
        expect(q('[data-testid="public-tracking-step-created"]')?.textContent).toContain('IST')
    })

    it('keeps the link out of search engines and the Referer while open', async () => {
        track.mockResolvedValue({ ok: true, tracking: tracking() })
        await mount()
        expect(document.head.querySelector('meta[name="robots"][data-public-tracking]')?.getAttribute('content')).toBe('noindex, nofollow')
        expect(document.head.querySelector('meta[name="referrer"][data-public-tracking]')?.getAttribute('content')).toBe('no-referrer')
        await act(async () => root!.unmount())
        root = null
        expect(document.head.querySelector('meta[data-public-tracking]')).toBeNull()
    })

    it('shows the delivery code while the goods are on the way, and none without one', async () => {
        track.mockResolvedValue({ ok: true, tracking: tracking({ deliveryCode: '0427' }) })
        await mount()
        const box = q('[data-testid="public-tracking-delivery-code"]')
        expect(box?.textContent).toContain('0427')
        expect(box?.textContent).toContain('only after you have received')
        // OPS-2: labelled as the LR's code so it is not confused with the driver's trip Delivery OTP.
        expect(box?.textContent).toContain('LR delivery code')
    })

    it('shows no delivery code box when there is no code', async () => {
        track.mockResolvedValue({ ok: true, tracking: tracking({ status: 'delivered' }) })
        await mount()
        expect(q('[data-testid="public-tracking-delivery-code"]')).toBeNull()
    })

    it('flags a reported issue', async () => {
        track.mockResolvedValue({ ok: true, tracking: tracking({ status: 'disputed' }) })
        await mount()
        expect(q('[role="alert"]')?.textContent).toContain('An issue has been reported')
    })

    it('says the link is not valid for an unknown token', async () => {
        track.mockResolvedValue({ ok: false, error: 'not_found' })
        await mount()
        expect(q('[data-testid="public-tracking-not-found"]')?.textContent).toContain('This tracking link is not valid')
        expect(q('[data-testid="public-tracking-card"]')).toBeNull()
    })

    it('offers a retry when tracking cannot be loaded, and retries', async () => {
        track.mockResolvedValueOnce({ ok: false, error: 'unavailable' }).mockResolvedValueOnce({ ok: true, tracking: tracking() })
        await mount()
        const retry = q('[data-testid="public-tracking-unavailable"] button') as HTMLButtonElement
        await act(async () => {
            retry.dispatchEvent(new MouseEvent('click', { bubbles: true }))
            await new Promise((r) => setTimeout(r, 0))
        })
        expect(track).toHaveBeenCalledTimes(2)
        expect(q('[data-testid="public-tracking-card"]')).not.toBeNull()
    })

    it('treats a thrown error as unavailable', async () => {
        track.mockRejectedValue(new Error('offline'))
        await mount()
        expect(q('[data-testid="public-tracking-unavailable"]')).not.toBeNull()
    })

    it('formats times in India time', () => {
        expect(formatTrackingTime('2026-12-02T04:30:00Z')).toMatch(/2 Dec 2026.*10:00.*IST/)
    })
})
