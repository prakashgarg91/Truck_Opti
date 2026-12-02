import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Launch a11y audit items 1 and 5: the header bell is named, and the two drawers are
// <aside> landmarks with distinct accessible names.

vi.mock('../components/OfflineBanner', () => ({ default: () => null }))
vi.mock('../components/InstallPrompt', () => ({ default: () => null }))
vi.mock('../stores/authStore', () => ({
    useAuthStore: () => ({
        user: { id: 'u1', role: 'agency', email: 'a@b.c', name: 'Owner' },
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

async function mountShell(): Promise<HTMLElement> {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(
            createElement(
                MemoryRouter,
                { initialEntries: ['/agency/dashboard'] },
                createElement(
                    Routes,
                    null,
                    createElement(
                        Route,
                        { element: createElement(MobileLayout) },
                        createElement(Route, { path: '/agency/dashboard', element: createElement('div', null, 'Dashboard body') }),
                    ),
                ),
            ),
        )
        await new Promise((r) => setTimeout(r, 0))
    })
    return container
}

afterEach(async () => {
    if (root) {
        await act(async () => root!.unmount())
        root = null
    }
    container?.remove()
    container = null
})

describe('MobileLayout accessible names and landmarks (a11y audit items 1 and 5)', () => {
    it('names the icon-only notifications bell in the header', async () => {
        const scope = await mountShell()
        const bell = scope.querySelector('button[aria-label="Notifications"]') as HTMLButtonElement | null
        expect(bell).not.toBeNull()
        expect(bell!.textContent).toBe('')
    })

    it('gives each aside a distinct accessible name', async () => {
        const scope = await mountShell()
        const asides = Array.from(scope.querySelectorAll('aside'))
        expect(asides.length).toBe(2)
        const names = asides.map((a) => a.getAttribute('aria-label'))
        expect(names.every((n) => !!n)).toBe(true)
        expect(new Set(names).size).toBe(2)
    })

    it('keeps exactly one main landmark in the authenticated shell', async () => {
        const scope = await mountShell()
        expect(scope.querySelectorAll('main').length).toBe(1)
    })
})
