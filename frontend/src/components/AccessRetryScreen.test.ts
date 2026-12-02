import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Caller side of the role-lookup failure state. The store (authStore.ts) sets
// accessError 'role_lookup_failed' and role 'unresolved' when no earlier role is known.
// Every guard must show AccessRetryScreen, never a shell and never a redirect to /dashboard.

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

interface MockUser {
    id: string
    role: string
}

interface MockAuthState {
    user: MockUser | null
    isLoading: boolean
    isAuthenticated: boolean
    accessError: 'role_lookup_failed' | null
    retryAccess: () => Promise<void>
    logout: () => Promise<void>
}

const h = vi.hoisted(() => ({
    state: {} as MockAuthState,
}))

vi.mock('../stores/authStore', () => ({
    useAuthStore: () => h.state,
}))

// App.tsx eagerly imports these; stub them so importing App does not load the real pages.
vi.mock('../layouts/MobileLayout', () => ({ default: () => null }))
vi.mock('../layouts/AuthLayout', () => ({ default: () => null }))
vi.mock('../layouts/DriverLayout', () => ({ default: () => null }))
vi.mock('../layouts/AgencyLayout', () => ({ default: () => null }))
vi.mock('../pages/auth/LoginPage', () => ({ default: () => null }))
vi.mock('../pages/auth/SignupPage', () => ({ default: () => null }))
vi.mock('../pages/auth/OTPPage', () => ({ default: () => null }))
vi.mock('../pages/auth/AuthCallbackPage', () => ({ default: () => null }))
vi.mock('../pages/auth/ForgotPasswordPage', () => ({ default: () => null }))
vi.mock('../pages/auth/ResetPasswordPage', () => ({ default: () => null }))

import AccessRetryScreen from './AccessRetryScreen'
import ProtectedRoute, { getDefaultHomePathForRole } from './ProtectedRoute'
import { RoleGate, RoleHome } from '../App'

const RETRY_MESSAGE = 'We could not check your account access. Check your connection and try again.'
const STILL_FAILED = 'We still could not check your access. Try again in a moment.'

let cleanups: Array<() => void> = []

function resetState(overrides: Partial<MockAuthState> = {}) {
    h.state = {
        user: { id: 'u-1', role: 'user' },
        isLoading: false,
        isAuthenticated: true,
        accessError: null,
        retryAccess: vi.fn(async () => {}),
        logout: vi.fn(async () => {}),
        ...overrides,
    }
}

function Probe() {
    return createElement('span', { 'data-testid': 'location' }, useLocation().pathname)
}

function renderAt(path: string, routes: ReactNode[]) {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root: Root = createRoot(container)
    act(() => {
        root.render(
            createElement(
                MemoryRouter,
                { initialEntries: [path] },
                createElement(Probe),
                createElement(Routes, null, ...routes),
            ),
        )
    })
    cleanups.push(() => {
        act(() => root.unmount())
        container.remove()
    })
    return container
}

function route(path: string, element: ReactNode) {
    return createElement(Route, { key: path, path, element })
}

function buttonByLabel(container: HTMLElement, label: string): HTMLButtonElement {
    const found = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)
    expect(found, `expected a "${label}" button`).toBeTruthy()
    return found as HTMLButtonElement
}

function locationOf(container: HTMLElement): string | null | undefined {
    return container.querySelector('[data-testid="location"]')?.textContent
}

function expectRetryScreen(container: HTMLElement) {
    expect(container.textContent).toContain('Account access unavailable')
    expect(container.textContent).toContain(RETRY_MESSAGE)
    expect(buttonByLabel(container, 'Try again')).toBeTruthy()
    expect(buttonByLabel(container, 'Sign out')).toBeTruthy()
}

beforeEach(() => {
    resetState()
})

afterEach(() => {
    cleanups.forEach((fn) => fn())
    cleanups = []
    document.body.innerHTML = ''
})

describe('AccessRetryScreen', () => {
    it('renders the plain-language message, both actions, and a polite status region', () => {
        const container = renderAt('/', [route('/', createElement(AccessRetryScreen))])

        expectRetryScreen(container)
        const status = container.querySelector('[role="status"]')
        expect(status?.getAttribute('aria-live')).toBe('polite')
    })

    it('keeps 44px touch targets on both actions', () => {
        const container = renderAt('/', [route('/', createElement(AccessRetryScreen))])

        expect(buttonByLabel(container, 'Try again').className).toContain('min-h-[44px]')
        expect(buttonByLabel(container, 'Sign out').className).toContain('min-h-[44px]')
    })

    it('Try again calls retryAccess once, shows the loading state, then reports a still-failed result', async () => {
        let resolveRetry: () => void = () => {}
        const retryAccess = vi.fn(() => new Promise<void>((resolve) => { resolveRetry = resolve }))
        resetState({ accessError: 'role_lookup_failed', user: { id: 'u-1', role: 'unresolved' }, retryAccess })
        const container = renderAt('/', [route('/', createElement(AccessRetryScreen))])

        await act(async () => {
            buttonByLabel(container, 'Try again').click()
        })

        expect(retryAccess).toHaveBeenCalledTimes(1)
        expect(container.querySelector('[role="status"]')?.textContent).toContain('Checking your access...')
        expect(buttonByLabel(container, 'Try again').disabled).toBe(true)

        // A second press while the lookup is running must not start another lookup.
        await act(async () => {
            buttonByLabel(container, 'Try again').click()
        })
        expect(retryAccess).toHaveBeenCalledTimes(1)

        await act(async () => {
            resolveRetry()
        })

        expect(container.querySelector('[role="status"]')?.textContent).toContain(STILL_FAILED)
        expect(buttonByLabel(container, 'Try again').disabled).toBe(false)
    })

    it('Sign out calls logout and does not retry the lookup', async () => {
        const logout = vi.fn(async () => {})
        const retryAccess = vi.fn(async () => {})
        resetState({ accessError: 'role_lookup_failed', retryAccess, logout })
        const container = renderAt('/', [route('/', createElement(AccessRetryScreen))])

        await act(async () => {
            buttonByLabel(container, 'Sign out').click()
        })

        expect(logout).toHaveBeenCalledTimes(1)
        expect(retryAccess).not.toHaveBeenCalled()
    })
})

describe('ProtectedRoute with a failed role lookup', () => {
    it('renders the retry screen for accessError role_lookup_failed and never mounts the page or redirects', () => {
        resetState({ accessError: 'role_lookup_failed', user: { id: 'u-1', role: 'user' } })
        const container = renderAt('/dashboard', [
            route('/dashboard', createElement(ProtectedRoute, { allowedRoles: ['user'], children: createElement('p', null, 'DASHBOARD_PAGE') })),
            route('/login', createElement('p', null, 'LOGIN_PAGE')),
        ])

        expectRetryScreen(container)
        expect(container.textContent).not.toContain('DASHBOARD_PAGE')
        expect(container.textContent).not.toContain('LOGIN_PAGE')
        expect(locationOf(container)).toBe('/dashboard')
    })

    it('renders the retry screen for role unresolved even without accessError', () => {
        resetState({ user: { id: 'u-1', role: 'unresolved' }, accessError: null })
        const container = renderAt('/agency/dashboard', [
            route('/agency/dashboard', createElement(ProtectedRoute, { allowedRoles: ['agency'], children: createElement('p', null, 'AGENCY_PAGE') })),
        ])

        expectRetryScreen(container)
        expect(container.textContent).not.toContain('Permission denied')
        expect(container.textContent).not.toContain('AGENCY_PAGE')
    })
})

describe('RoleHome with a failed role lookup', () => {
    it('shows the retry screen instead of redirecting an unresolved user to /dashboard', () => {
        resetState({ user: { id: 'u-1', role: 'unresolved' }, accessError: 'role_lookup_failed' })
        const container = renderAt('/', [
            route('/', createElement(RoleHome)),
            route('/dashboard', createElement('p', null, 'DASHBOARD_PAGE')),
        ])

        expectRetryScreen(container)
        expect(container.textContent).not.toContain('DASHBOARD_PAGE')
        expect(locationOf(container)).toBe('/')
    })

    it('shows the retry screen when accessError is set on a previously known role', () => {
        resetState({ user: { id: 'u-1', role: 'user' }, accessError: 'role_lookup_failed' })
        const container = renderAt('/', [
            route('/', createElement(RoleHome)),
            route('/dashboard', createElement('p', null, 'DASHBOARD_PAGE')),
        ])

        expectRetryScreen(container)
        expect(container.textContent).not.toContain('DASHBOARD_PAGE')
    })
})

describe('RoleGate with a failed role lookup', () => {
    it('shows the retry screen for an unresolved user instead of redirecting to /dashboard', () => {
        resetState({ user: { id: 'u-1', role: 'unresolved' }, accessError: 'role_lookup_failed' })
        const container = renderAt('/packing', [
            route('/packing', createElement(RoleGate, { roles: ['user', 'admin'], children: createElement('p', null, 'PACKING_PAGE') })),
            route('/dashboard', createElement('p', null, 'DASHBOARD_PAGE')),
        ])

        expectRetryScreen(container)
        expect(container.textContent).not.toContain('PACKING_PAGE')
        expect(container.textContent).not.toContain('DASHBOARD_PAGE')
        expect(locationOf(container)).toBe('/packing')
    })
})

describe('normal roles are unaffected', () => {
    it('a customer reaches the customer shell page through ProtectedRoute and RoleGate', () => {
        resetState({ user: { id: 'u-1', role: 'user' }, accessError: null })
        const container = renderAt('/dashboard', [
            route('/dashboard', createElement(
                ProtectedRoute,
                null,
                createElement(RoleGate, { roles: ['user', 'admin'], children: createElement('p', null, 'DASHBOARD_PAGE') }),
            )),
        ])

        expect(container.textContent).toContain('DASHBOARD_PAGE')
        expect(container.textContent).not.toContain('Account access unavailable')
    })

    it('an agency member reaches the agency portal through ProtectedRoute', () => {
        resetState({ user: { id: 'u-2', role: 'agency' }, accessError: null })
        const container = renderAt('/agency/dashboard', [
            route('/agency/dashboard', createElement(ProtectedRoute, { allowedRoles: ['agency'], children: createElement('p', null, 'AGENCY_PAGE') })),
        ])

        expect(container.textContent).toContain('AGENCY_PAGE')
        expect(container.textContent).not.toContain('Account access unavailable')
    })

    it('a wrong role still gets the permission-denied state', () => {
        resetState({ user: { id: 'u-3', role: 'driver' }, accessError: null })
        const container = renderAt('/agency/dashboard', [
            route('/agency/dashboard', createElement(ProtectedRoute, { allowedRoles: ['agency'], children: createElement('p', null, 'AGENCY_PAGE') })),
        ])

        expect(container.textContent).toContain('Permission denied')
        expect(container.textContent).not.toContain('AGENCY_PAGE')
    })

    it('a signed-out visitor is still redirected to /login', () => {
        resetState({ user: null, isAuthenticated: false, accessError: null })
        const container = renderAt('/dashboard', [
            route('/dashboard', createElement(ProtectedRoute, null, createElement('p', null, 'DASHBOARD_PAGE'))),
            route('/login', createElement('p', null, 'LOGIN_PAGE')),
        ])

        expect(container.textContent).toContain('LOGIN_PAGE')
        expect(container.textContent).not.toContain('Account access unavailable')
    })

    it('RoleHome still sends a known role to its own home', () => {
        resetState({ user: { id: 'u-2', role: 'agency' }, accessError: null })
        const container = renderAt('/', [
            route('/', createElement(RoleHome)),
            route('/agency/dashboard', createElement('p', null, 'AGENCY_DASHBOARD')),
        ])

        expect(container.textContent).toContain('AGENCY_DASHBOARD')
        expect(container.textContent).not.toContain('Account access unavailable')
    })

    it('RoleGate still redirects an unlisted known role to its own home', () => {
        resetState({ user: { id: 'u-4', role: 'driver' }, accessError: null })
        const container = renderAt('/packing', [
            route('/packing', createElement(RoleGate, { roles: ['user', 'admin'], children: createElement('p', null, 'PACKING_PAGE') })),
            route('/driver/dashboard', createElement('p', null, 'DRIVER_DASHBOARD')),
        ])

        expect(container.textContent).toContain('DRIVER_DASHBOARD')
        expect(container.textContent).not.toContain('PACKING_PAGE')
    })
})

describe('getDefaultHomePathForRole', () => {
    it('never maps the unresolved role to a shell', () => {
        expect(getDefaultHomePathForRole('unresolved')).toBe('/')
        expect(getDefaultHomePathForRole('user')).toBe('/dashboard')
        expect(getDefaultHomePathForRole('admin')).toBe('/admin')
        expect(getDefaultHomePathForRole('driver')).toBe('/driver/dashboard')
        expect(getDefaultHomePathForRole('agency')).toBe('/agency/dashboard')
    })
})
