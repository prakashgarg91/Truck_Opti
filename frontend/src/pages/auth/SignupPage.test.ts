import { act } from 'react'
import { createElement } from 'react'
import type { ComponentType } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// TO-123: the signup surface renders only enabled, configured signup methods
// and never suggests an unavailable one or leaks environment copy.
const h = vi.hoisted(() => ({
    isSupabaseReachable: vi.fn(async () => true),
    signUpWithEmail: vi.fn(async () => undefined),
    signUpWithEmailPassword: vi.fn(async () => ({ session: null })),
    caps: null as unknown as Record<string, unknown>,
}))

vi.mock('../../lib/supabase', () => ({
    supabase: {},
    isSupabaseConfigured: true,
    isSupabaseReachable: h.isSupabaseReachable,
}))

vi.mock('../../lib/authSurfaceMethods', () => ({
    get authSurfaceMethods() {
        return h.caps
    },
}))

vi.mock('../../services/supabaseApi', () => ({
    authSupabaseApi: {
        signUpWithEmail: h.signUpWithEmail,
        signUpWithEmailPassword: h.signUpWithEmailPassword,
    },
}))

vi.mock('react-hot-toast', () => ({
    default: { success: vi.fn(), error: vi.fn() },
}))

type MethodToggles = {
    google?: boolean
    email?: boolean
    password?: boolean
}

function capabilities(toggles: MethodToggles = {}) {
    const method = (id: string, enabled: boolean) => ({
        id,
        enabled,
        level: enabled ? 'configured' : 'intentionally_disabled',
        detail: enabled ? 'enabled' : 'intentionally disabled',
    })
    return {
        google: method('google', toggles.google ?? false),
        emailOtp: method('email_otp', toggles.email ?? false),
        phoneOtp: method('phone_otp', false),
        officePassword: method('office_password', toggles.password ?? false),
        hasCloudMethod: Boolean(toggles.google || toggles.email),
    }
}

const Landed = () => {
    const location = useLocation()
    const st = location.state as { from?: { pathname?: string }; returnTo?: string } | null
    const from = st?.from?.pathname
    const rt = st?.returnTo
    return createElement('div', { id: 'landed' }, `landed=${location.pathname}${from ? ` from=${from}` : ''}${rt ? ` returnTo=${rt}` : ''}`)
}

async function freshPage() {
    vi.resetModules()
    const mod = await import('../../pages/auth/SignupPage')
    return mod.default as ComponentType
}

function renderPage(Page: ComponentType, initialEntry: string | { pathname: string; state?: unknown } = '/signup') {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root: Root = createRoot(container)
    act(() => {
        root.render(
            createElement(
                QueryClientProvider,
                { client: new QueryClient() },
                createElement(
                    MemoryRouter,
                    { initialEntries: [initialEntry] },
                    createElement(
                        Routes,
                        null,
                        createElement(Route, { path: '/signup', element: createElement(Page) }),
                        createElement(Route, { path: '*', element: createElement(Landed) }),
                    ),
                ),
            ),
        )
    })
    return { container, root }
}

beforeEach(() => {
    h.isSupabaseReachable.mockReset()
    h.isSupabaseReachable.mockResolvedValue(true)
    h.signUpWithEmail.mockReset()
    h.signUpWithEmailPassword.mockReset()
    h.signUpWithEmailPassword.mockResolvedValue({ session: null })
    document.title = ''
})

describe('SignupPage method availability (TO-123)', () => {
    it('email OTP only: renders the email form with no dead password field', async () => {
        h.caps = capabilities({ email: true, google: true })
        const Page = await freshPage()
        const { container, root } = renderPage(Page)

        expect(container.querySelector('input[autocomplete="email"]')).toBeTruthy()
        expect(container.textContent).toContain('Create Account')
        expect(container.textContent).not.toContain('Create Password Account')
        expect(container.textContent).not.toContain('Email Signup Disabled')
        expect(container.textContent).not.toContain('in this environment')
        expect(container.textContent).not.toContain('VITE_')
        root.unmount()
    })

    it('password only: renders the password form with no method chooser', async () => {
        h.caps = capabilities({ password: true, google: true })
        const Page = await freshPage()
        const { container, root } = renderPage(Page)

        expect(container.querySelector('input[autocomplete="new-password"]')).toBeTruthy()
        expect(container.textContent).toContain('Create Password Account')
        expect(container.textContent).not.toContain('Choose signup method')
        root.unmount()
    })

    it('both methods: renders the chooser with pressed state', async () => {
        h.caps = capabilities({ email: true, password: true, google: true })
        const Page = await freshPage()
        const { container, root } = renderPage(Page)

        expect(container.textContent).toContain('Choose signup method')
        const otpButton = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Email OTP')
        const passwordButton = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Password')
        expect(otpButton?.getAttribute('aria-pressed')).toBe('true')
        expect(passwordButton?.getAttribute('aria-pressed')).toBe('false')
        root.unmount()
    })

    it('google-only signup: honest notice plus the Google path, and no email/password form', async () => {
        h.caps = capabilities({ google: true })
        const Page = await freshPage()
        const { container, root } = renderPage(Page)

        expect(container.textContent).toContain('Email signup is not available right now')
        expect(container.textContent).toContain('Sign up with Google')
        expect(container.querySelector('form')).toBeNull()
        expect(container.textContent).not.toContain('Create Account')
        expect(container.textContent).not.toContain('VITE_')
        root.unmount()
    })

    it('no methods at all: honest maintenance state whose button reaches the device-local workspace', async () => {
        h.caps = capabilities()
        const Page = await freshPage()
        const { container, root } = renderPage(Page)

        expect(container.textContent).toContain('Sign-up is being set up and is not available right now.')
        expect(container.textContent).not.toContain('Sign up with Google')

        const button = [...container.querySelectorAll('button')].find((b) =>
            (b.textContent ?? '').includes('Start using TruckOpti on this device')
        )
        expect(button).toBeTruthy()
        await act(async () => {
            button!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
            await Promise.resolve()
        })

        expect(container.textContent).toContain('landed=/local-start')
        root.unmount()
    })
})

// AUTH-6: a signed-in user on /signup is sent on instead of creating a second account.
describe('SignupPage sends a signed-in user on (AUTH-6)', () => {
    it('a signed-in agency owner on /signup goes to the agency home', async () => {
        h.caps = capabilities({ google: true })
        const Page = await freshPage()
        const { useAuthStore } = await import('../../stores/authStore')
        useAuthStore.setState({
            user: { id: 'u-1', email: 'a@b.c', name: null, phone: null, phone_verified: false, google_linked: true, profile_picture: null, role: 'agency' },
            isAuthenticated: true,
            isLoading: false,
            authMode: 'supabase',
        } as never)
        const { container, root } = renderPage(Page)
        await act(async () => { await Promise.resolve() })
        expect(container.textContent).toContain('landed=/agency/dashboard')
        root.unmount()
    })
})

// AUTH-10: signup keeps the return path and points agencies and drivers to their own sign-up.
describe('SignupPage keeps the return path and offers role sign-up (AUTH-10)', () => {
    it('Log In carries the invite path back to login', async () => {
        h.caps = capabilities({ email: true, google: true })
        const Page = await freshPage()
        const { container, root } = renderPage(Page, { pathname: '/signup', state: { from: { pathname: '/invite/abc' } } })
        await act(async () => { await Promise.resolve() })
        const link = [...container.querySelectorAll('a')].find((a) => a.textContent?.trim() === 'Log In') as HTMLAnchorElement
        await act(async () => { link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })) })
        expect(container.textContent).toContain('landed=/login from=/invite/abc')
        root.unmount()
    })

    it('AUTH-2: a plain Sign Up with a stale saved path clears it', async () => {
        h.caps = capabilities({ email: true, google: true })
        window.sessionStorage.setItem('truckopti-auth-return-to', '/agency/register')
        const Page = await freshPage()
        const { container, root } = renderPage(Page)
        await act(async () => { await Promise.resolve() })
        expect(window.sessionStorage.getItem('truckopti-auth-return-to')).toBeNull()
        const link = [...container.querySelectorAll('a')].find((a) => a.textContent?.trim() === 'Log In') as HTMLAnchorElement
        await act(async () => { link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })) })
        expect(container.textContent).not.toContain('from=/agency/register')
        root.unmount()
    })

    it('links to agency and driver registration', async () => {
        h.caps = capabilities({ email: true, google: true })
        const Page = await freshPage()
        const { container, root } = renderPage(Page)
        await act(async () => { await Promise.resolve() })
        const hrefs = [...container.querySelectorAll('a')].map((a) => a.getAttribute('href'))
        expect(hrefs).toContain('/agency/register')
        expect(hrefs).toContain('/driver/register')
        expect(container.textContent).toContain('Register your agency')
        expect(container.textContent).toContain('Register as a driver')
        root.unmount()
    })

    it('email OTP signup passes the return path to the OTP screen', async () => {
        h.caps = capabilities({ email: true })
        h.signUpWithEmail.mockResolvedValue(undefined)
        const Page = await freshPage()
        const { container, root } = renderPage(Page, { pathname: '/signup', state: { from: { pathname: '/invite/abc' } } })
        await act(async () => { await Promise.resolve() })
        const setValue = (input: HTMLInputElement, value: string) => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
            input.dispatchEvent(new Event('input', { bubbles: true }))
        }
        const inputs = [...container.querySelectorAll('input')] as HTMLInputElement[]
        const nameInput = inputs.find((i) => i.autocomplete === 'name')
        const emailInput = inputs.find((i) => i.autocomplete === 'email') as HTMLInputElement
        await act(async () => {
            if (nameInput) setValue(nameInput, 'Asha Verma')
            setValue(emailInput, 'asha@example.com')
        })
        const form = container.querySelector('form') as HTMLFormElement
        await act(async () => {
            form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
            await new Promise((r) => setTimeout(r, 0))
        })
        await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
        expect(container.textContent).toContain('landed=/otp')
        expect(container.textContent).toContain('returnTo=/invite/abc')
        root.unmount()
    })
})
