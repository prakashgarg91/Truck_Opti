import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Gap G3: the customer shell menu is role-aware. A link is rendered only when the
// signed-in role may open its route under the App.tsx RoleGate, so drivers and agency
// staff never see links that would bounce them to their own home.

const h = vi.hoisted(() => ({ role: 'user' as string }))

vi.mock('../components/OfflineBanner', () => ({ default: () => null }))
vi.mock('../components/InstallPrompt', () => ({ default: () => null }))
vi.mock('../stores/authStore', () => ({
    useAuthStore: () => ({
        user: { id: 'u1', role: h.role, email: 'a@b.c', name: 'Tester' },
        logout: vi.fn(),
    }),
}))
vi.mock('../hooks/useSubscription', () => ({
    useSubscription: () => ({
        isActive: true, isTrial: false, isExpired: false, trialDaysRemaining: 0, plan: null, isLoading: false,
    }),
}))
vi.mock('../lib/supabase', () => ({ isSupabaseConfigured: false, supabase: {} }))
vi.mock('../services/supabaseApi', () => ({
    notificationsSupabaseApi: {
        subscribeToNotifications: vi.fn(),
        unsubscribe: vi.fn(),
        getUnreadCount: vi.fn(async () => 0),
        getNotifications: vi.fn(async () => []),
        markAsRead: vi.fn(),
        markAllAsRead: vi.fn(),
        clearAll: vi.fn(),
    },
}))

import MobileLayout from './MobileLayout'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root | null = null
let container: HTMLElement | null = null

async function mountAs(role: string): Promise<HTMLElement> {
    h.role = role
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(
            createElement(
                MemoryRouter,
                { initialEntries: ['/dashboard'] },
                createElement(
                    Routes,
                    null,
                    createElement(
                        Route,
                        { element: createElement(MobileLayout) },
                        createElement(Route, { path: '/dashboard', element: createElement('div', null, 'Dashboard body') }),
                    ),
                    createElement(Route, { path: '/profile', element: createElement('div', null, 'PROFILE PAGE') }),
                ),
            ),
        )
        await new Promise((r) => setTimeout(r, 0))
    })
    return container
}

function linkHrefs(scope: HTMLElement): Set<string> {
    return new Set(Array.from(scope.querySelectorAll('a[href]')).map((a) => a.getAttribute('href') ?? ''))
}

function buttonLabels(scope: HTMLElement): Set<string> {
    return new Set(Array.from(scope.querySelectorAll('button')).map((b) => (b.textContent ?? '').trim()))
}

const CUSTOMER_LINKS = ['/dashboard', '/sale-orders', '/packing', '/routes', '/tracking', '/history']
const DRIVER_BOUNCING_LINKS = ['/dashboard', '/sale-orders', '/packing', '/tracking', '/history']
const AGENCY_BOUNCING_LINKS = ['/dashboard', '/sale-orders', '/packing', '/tracking', '/history']

afterEach(async () => {
    if (root) {
        await act(async () => root!.unmount())
        root = null
    }
    container?.remove()
    container = null
})

describe('MobileLayout role-aware customer menu (gap G3)', () => {
    it('shows the full customer menu to a customer user', async () => {
        const scope = await mountAs('user')
        const hrefs = linkHrefs(scope)
        for (const path of CUSTOMER_LINKS) expect(hrefs.has(path)).toBe(true)
        const labels = buttonLabels(scope)
        expect(labels.has('Management')).toBe(true)
        expect(labels.has('Company Profile')).toBe(true)
        expect(labels.has('Settings')).toBe(true)
        expect(labels.has('Subscription')).toBe(true)
        expect(labels.has('Help & Support')).toBe(true)
        expect(hrefs.has('/admin')).toBe(false)
    })

    it('shows the same customer menu plus admin links to an admin', async () => {
        const scope = await mountAs('admin')
        const hrefs = linkHrefs(scope)
        for (const path of CUSTOMER_LINKS) expect(hrefs.has(path)).toBe(true)
        expect(hrefs.has('/admin')).toBe(true)
        expect(hrefs.has('/admin/drivers')).toBe(true)
        const labels = buttonLabels(scope)
        expect(labels.has('Management')).toBe(true)
        expect(labels.has('Company Profile')).toBe(true)
        expect(labels.has('Settings')).toBe(true)
    })

    it('hides every link that would bounce a driver', async () => {
        const scope = await mountAs('driver')
        const hrefs = linkHrefs(scope)
        for (const path of DRIVER_BOUNCING_LINKS) expect(hrefs.has(path)).toBe(false)
        expect(hrefs.has('/management')).toBe(false)
        expect(hrefs.has('/settings/company')).toBe(false)
        const labels = buttonLabels(scope)
        expect(labels.has('Management')).toBe(false)
        expect(labels.has('Company Profile')).toBe(false)
        // Driver may open /profile, and Subscription and Help have no role gate.
        expect(labels.has('Settings')).toBe(true)
        expect(labels.has('Subscription')).toBe(true)
        expect(labels.has('Help & Support')).toBe(true)
    })

    it('hides every link that would bounce agency staff, but keeps Routes and Company Profile', async () => {
        const scope = await mountAs('agency')
        const hrefs = linkHrefs(scope)
        for (const path of AGENCY_BOUNCING_LINKS) expect(hrefs.has(path)).toBe(false)
        expect(hrefs.has('/management')).toBe(false)
        expect(hrefs.has('/routes')).toBe(true)
        const labels = buttonLabels(scope)
        expect(labels.has('Management')).toBe(false)
        expect(labels.has('Settings')).toBe(false)
        expect(labels.has('Company Profile')).toBe(true)
        expect(labels.has('Subscription')).toBe(true)
        expect(labels.has('Help & Support')).toBe(true)
    })

    it('does not navigate an agency user to /profile from the profile card', async () => {
        const scope = await mountAs('agency')
        const name = Array.from(scope.querySelectorAll('p')).find((p) => p.textContent === 'Tester')
        expect(name).toBeDefined()
        const card = name!.closest('.px-5') as HTMLElement
        await act(async () => { card.click(); await new Promise((r) => setTimeout(r, 0)) })
        expect(scope.textContent).not.toContain('PROFILE PAGE')
        expect(scope.textContent).toContain('Dashboard body')
    })

    it('opens /profile from the profile card for a driver', async () => {
        const scope = await mountAs('driver')
        const name = Array.from(scope.querySelectorAll('p')).find((p) => p.textContent === 'Tester')
        const card = name!.closest('.px-5') as HTMLElement
        await act(async () => { card.click(); await new Promise((r) => setTimeout(r, 0)) })
        expect(scope.textContent).toContain('PROFILE PAGE')
    })
})
