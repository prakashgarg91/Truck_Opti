import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The phone header must carry a reachable Sign out: the desktop sidebar is
// hidden below md, so without it phone users cannot log out.

const h = vi.hoisted(() => ({
    signOut: vi.fn(),
    logout: vi.fn(),
    toastError: vi.fn(),
    toastSuccess: vi.fn(),
}))

vi.mock('react-hot-toast', () => ({ default: { error: h.toastError, success: h.toastSuccess } }))
vi.mock('../lib/supabase', () => ({ supabase: { auth: { signOut: h.signOut } } }))
vi.mock('../stores/authStore', () => ({ useAuthStore: () => ({ user: { name: 'Ravi', email: 'ravi@example.com' }, logout: h.logout }) }))
vi.mock('../components/OfflineBanner', () => ({ default: () => null }))

import DriverLayout from './DriverLayout'
import { useLanguageStore } from '../stores/languageStore'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let container: HTMLElement | null = null

async function mount(): Promise<HTMLElement> {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(
            createElement(
                MemoryRouter,
                { initialEntries: ['/driver/dashboard'] },
                createElement(
                    Routes,
                    null,
                    createElement(Route, { path: '/driver', element: createElement(DriverLayout) }, createElement(Route, { path: 'dashboard', element: createElement('div', null, 'HOME') })),
                    createElement(Route, { path: '/login', element: createElement('div', { 'data-testid': 'login' }, 'LOGIN') })
                )
            )
        )
    })
    return container
}

afterEach(async () => {
    if (root) await act(async () => root!.unmount())
    root = null
    container?.remove()
    container = null
})

describe('DriverLayout sign out', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        h.signOut.mockResolvedValue({ error: null })
        h.logout.mockResolvedValue(undefined)
    })

    it('has a Sign out button in the mobile header with a 44px target', async () => {
        const view = await mount()
        const header = view.querySelector('header') as HTMLElement
        expect(header).not.toBeNull()
        const button = header.querySelector('button[aria-label="Sign out"]') as HTMLButtonElement
        expect(button).not.toBeNull()
        expect(button.className).toContain('min-h-[44px]')
        expect(button.textContent).toContain('Sign out')
    })

    // AUTH-5: sign-out goes through the app's own logout (which also ends an offline or
    // device-local session), never a bare supabase.auth.signOut() whose {error} is ignored.
    it('signs out through the app logout and goes to the login page without a confirm step', async () => {
        const view = await mount()
        const button = view.querySelector('header button[aria-label="Sign out"]') as HTMLButtonElement
        await act(async () => {
            button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
            await new Promise((resolve) => setTimeout(resolve, 0))
        })
        expect(h.logout).toHaveBeenCalledTimes(1)
        expect(h.signOut).not.toHaveBeenCalled()
        expect(view.querySelector('[data-testid="login"]')).not.toBeNull()
        expect(h.toastSuccess).toHaveBeenCalledWith('Signed out')
    })

    it('stays and tells the driver when sign out fails, without saying Signed out', async () => {
        h.logout.mockRejectedValue(new Error('storage unavailable'))
        const view = await mount()
        const button = view.querySelector('header button[aria-label="Sign out"]') as HTMLButtonElement
        await act(async () => {
            button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
            await new Promise((resolve) => setTimeout(resolve, 0))
        })
        expect(h.toastError).toHaveBeenCalled()
        expect(h.toastSuccess).not.toHaveBeenCalledWith('Signed out')
        expect(view.querySelector('[data-testid="login"]')).toBeNull()
    })
})

describe('DriverLayout bottom nav', () => {
    it('pads the bottom nav with the defined safe-area class so tabs clear the home indicator', async () => {
        const view = await mount()
        const nav = view.querySelector('nav.fixed.bottom-0') as HTMLElement
        expect(nav).not.toBeNull()
        expect(nav.classList.contains('safe-area-inset-bottom')).toBe(true)
        expect(nav.classList.contains('safe-bottom')).toBe(false)
    })
})

// AUTH-7: the driver shell has an English / Hindi switch and Hindi navigation.
describe('DriverLayout language', () => {
    afterEach(() => {
        useLanguageStore.setState({ language: 'en' })
    })

    it('switching to Hindi shows Hindi navigation and sign-out labels', async () => {
        const view = await mount()
        expect(view.textContent).toContain('Earnings')
        const toggle = view.querySelector('[data-testid="language-toggle"]') as HTMLButtonElement
        expect(toggle).not.toBeNull()
        await act(async () => {
            toggle.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        })
        expect(view.textContent).toContain('कमाई')
        expect(view.textContent).toContain('यात्राएं')
        expect(view.textContent).toContain('साइन आउट')
    })
})
