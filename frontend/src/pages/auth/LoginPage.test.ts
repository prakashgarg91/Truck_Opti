import { act } from 'react'
import { createElement } from 'react'
import type { ComponentType } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// TO-123: every login surface renders only the sign-in methods the canonical
// capability model calls enabled, never suggests an unavailable method, and
// never leaks environment names or developer setup copy to users.
const h = vi.hoisted(() => ({
    isSupabaseReachable: vi.fn(async () => true),
    signInWithEmail: vi.fn(async () => undefined),
    signInWithPhone: vi.fn(async () => undefined),
    signInWithEmailPassword: vi.fn(async () => ({ session: null })),
    signInWithGoogle: vi.fn(async () => null),
    caps: null as unknown as Record<string, unknown>,
}))

vi.mock('../../lib/supabase', () => ({
    supabase: {},
    isSupabaseConfigured: true,
    isSupabaseReachable: h.isSupabaseReachable,
}))

vi.mock('../../lib/authSurfaceMethods', () => ({
    // Getter: the mock registry survives vi.resetModules(), so the capability
    // object must be evaluated at import/use time to let tests flip it.
    get authSurfaceMethods() {
        return h.caps
    },
}))

vi.mock('../../services/supabaseApi', () => ({
    authSupabaseApi: {
        signInWithEmail: h.signInWithEmail,
        signInWithPhone: h.signInWithPhone,
        signInWithEmailPassword: h.signInWithEmailPassword,
        signInWithGoogle: h.signInWithGoogle,
    },
}))

vi.mock('react-hot-toast', () => ({
    default: { success: vi.fn(), error: vi.fn() },
}))

type MethodToggles = {
    google?: boolean
    email?: boolean
    phone?: boolean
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
        phoneOtp: method('phone_otp', toggles.phone ?? false),
        officePassword: method('office_password', toggles.password ?? false),
        hasCloudMethod: Boolean(toggles.google || toggles.email || toggles.phone),
    }
}

const Landed = () => {
    const location = useLocation()
    const from = (location.state as { from?: { pathname?: string } } | null)?.from?.pathname
    return createElement('div', { id: 'landed' }, `landed=${location.pathname}${from ? ` from=${from}` : ''}`)
}

async function freshPage() {
    vi.resetModules()
    const mod = await import('../../pages/auth/LoginPage')
    return mod.default as ComponentType
}

function renderPage(Page: ComponentType, initialEntry: string | { pathname: string; search?: string; state?: unknown } = '/login') {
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
                        createElement(Route, { path: '/login', element: createElement(Page) }),
                        createElement(Route, { path: '*', element: createElement(Landed) }),
                    ),
                ),
            ),
        )
    })
    return { container, root }
}

async function flush() {
    await act(async () => {
        await Promise.resolve()
        await Promise.resolve()
    })
}

async function click(container: HTMLElement, selector: string) {
    const button = [...container.querySelectorAll('button')].find((el) =>
        (el.textContent ?? '').includes(selector)
    )
    expect(button, `expected a button containing "${selector}"`).toBeTruthy()
    await act(async () => {
        button!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        await Promise.resolve()
    })
    return button!
}

function setInputValue(container: HTMLElement, selector: string, value: string) {
    const input = container.querySelector(selector) as HTMLInputElement | null
    expect(input, `expected an input matching ${selector}`).toBeTruthy()
    // React controlled inputs ignore direct value writes: go through the
    // native value setter so the input event is seen as a real change.
    const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
    act(() => {
        nativeSetter.call(input!, value)
        input!.dispatchEvent(new Event('input', { bubbles: true }))
    })
}

beforeEach(() => {
    h.isSupabaseReachable.mockReset()
    h.isSupabaseReachable.mockResolvedValue(true)
    h.signInWithEmail.mockReset()
    h.signInWithPhone.mockReset()
    h.signInWithEmailPassword.mockReset()
    h.signInWithEmailPassword.mockResolvedValue({ session: null })
    document.title = ''
    h.signInWithGoogle.mockReset()
    h.signInWithGoogle.mockResolvedValue(null)
    window.sessionStorage.clear()
})

describe('LoginPage method availability matrix (TO-123)', () => {
    it('no-provider: renders the honest maintenance state with a device-local workspace and no unavailable method', async () => {
        h.caps = capabilities()
        const Page = await freshPage()
        const { container, root } = renderPage(Page)
        await flush()

        expect(document.title).toBe('Welcome Back - TruckOpti')
        expect(container.textContent).toContain('Sign-in is being set up and is not available right now.')
        expect(container.textContent).toContain('Start using TruckOpti on this device')
        // No unavailable method is suggested anywhere.
        expect(container.querySelector('form')).toBeNull()
        expect(container.textContent).not.toContain('needs setup')
        expect(container.textContent).not.toContain('Continue with Google')
        expect(container.textContent).not.toContain('VITE_')
        expect(container.textContent).not.toContain('in this environment')
        root.unmount()
    })

    it('google-only: shows the Google path and no OTP or password form', async () => {
        h.caps = capabilities({ google: true })
        const Page = await freshPage()
        const { container, root } = renderPage(Page)
        await flush()

        expect(container.textContent).toContain('Continue with Google')
        expect(container.textContent).not.toContain('Receive OTP via')
        expect(container.textContent).not.toContain('Sign In with Password')
        expect(container.textContent).not.toContain('Sign-in is being set up')
        root.unmount()
    })

    it('password-only: defaults to the password form with no dead OTP chooser', async () => {
        h.caps = capabilities({ password: true })
        const Page = await freshPage()
        const { container, root } = renderPage(Page)
        await flush()

        expect(container.querySelector('input[autocomplete="current-password"]')).toBeTruthy()
        expect(container.textContent).toContain('Sign In with Password')
        expect(container.textContent).not.toContain('Choose sign-in method')
        expect(container.textContent).not.toContain('Receive OTP via')
        root.unmount()
    })

    it('email-only: offers the email OTP channel without phone channels', async () => {
        h.caps = capabilities({ email: true })
        const Page = await freshPage()
        const { container, root } = renderPage(Page)
        await flush()

        expect(container.querySelector('input[autocomplete="email"]')).toBeTruthy()
        expect(container.textContent).toContain('Send Email OTP')
        expect(container.textContent).toContain('Phone sign-in is not available yet')
        expect(container.textContent).not.toContain('WhatsApp')
        expect(container.textContent).not.toContain('SMS')
        root.unmount()
    })

    it('phone-only: offers SMS/WhatsApp without an email channel and explains the honest state', async () => {
        h.caps = capabilities({ phone: true })
        const Page = await freshPage()
        const { container, root } = renderPage(Page)
        await flush()

        expect(container.querySelector('input[autocomplete="tel"]')).toBeTruthy()
        expect(container.textContent).toContain('Get OTP')
        expect(container.textContent).toContain('Email sign-in is not available yet')
        expect(container.textContent).not.toContain('Send Email OTP')
        root.unmount()
    })

    it('email + phone + password: renders the method chooser with pressed state', async () => {
        h.caps = capabilities({ email: true, phone: true, password: true })
        const Page = await freshPage()
        const { container, root } = renderPage(Page)
        await flush()

        expect(container.textContent).toContain('Choose sign-in method')
        const otpButton = [...container.querySelectorAll('button')].find((b) => b.textContent === 'OTP')
        const passwordButton = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Password')
        expect(otpButton?.getAttribute('aria-pressed')).toBe('true')
        expect(passwordButton?.getAttribute('aria-pressed')).toBe('false')
        root.unmount()
    })

    it('hides the Google divider entirely when Google is not enabled', async () => {
        h.caps = capabilities({ email: true })
        const Page = await freshPage()
        const { container, root } = renderPage(Page)
        await flush()

        expect(container.textContent).not.toContain('Or continue with')
        expect(container.textContent).not.toContain('Continue with Google')
        root.unmount()
    })
})

describe('LoginPage surfaces (TO-123)', () => {
    it('driver surface renders its own title and registration link', async () => {
        h.caps = capabilities({ email: true, google: true })
        const Page = await freshPage()
        const { container, root } = renderPage(Page, '/login?mode=driver')
        await flush()

        expect(document.title).toBe('Driver Login - TruckOpti')
        expect(container.textContent).toContain('Register Driver')
        expect(container.textContent).not.toContain('VITE_')
        root.unmount()
    })

    it('agency surface renders its own title and registration link', async () => {
        h.caps = capabilities({ email: true, google: true })
        const Page = await freshPage()
        const { container, root } = renderPage(Page, '/login?mode=agency')
        await flush()

        expect(document.title).toBe('Agency Login - TruckOpti')
        expect(container.textContent).toContain('Register Agency')
        root.unmount()
    })

    it('office surface defaults to the working password path with keyboard focus on the identifier', async () => {
        h.caps = capabilities({ password: true })
        const Page = await freshPage()
        const { container, root } = renderPage(Page, '/login?mode=office')
        await flush()

        expect(document.title).toBe('Office Login - TruckOpti')
        expect(container.querySelector('input[autocomplete="current-password"]')).toBeTruthy()
        expect(document.activeElement?.getAttribute('autocomplete')).toBe('username')
        expect(container.textContent).toContain('Sign In with Password')
        // Office has no self-signup link.
        expect(container.textContent).not.toContain('Create Account')
        expect(container.textContent).not.toContain('VITE_')
        root.unmount()
    })

    it('office surface without password shows an honest blocked state and a local workspace', async () => {
        h.caps = capabilities()
        const Page = await freshPage()
        const { container, root } = renderPage(Page, '/login?mode=office')
        await flush()

        expect(document.title).toBe('Office Login - TruckOpti')
        expect(container.textContent).toContain(
            'Password sign-in is not available for office accounts yet. Ask your TruckOpti administrator for access.'
        )
        expect(container.textContent).toContain('Start using TruckOpti on this device')
        expect(container.textContent).not.toContain('VITE_')
        expect(container.textContent).not.toContain('needs setup')
        root.unmount()
    })

    it('partner surface defaults to the password path', async () => {
        h.caps = capabilities({ password: true })
        const Page = await freshPage()
        const { container, root } = renderPage(Page, '/login?mode=partner')
        await flush()

        expect(document.title).toBe('Partner Login - TruckOpti')
        expect(container.querySelector('input[autocomplete="current-password"]')).toBeTruthy()
        root.unmount()
    })
})

describe('LoginPage offline and password flows (TO-123)', () => {
    it('backend-down entry navigates to the device-local workspace at /local-start', async () => {
        h.caps = capabilities({ google: true })
        h.isSupabaseReachable.mockResolvedValue(false)
        const Page = await freshPage()
        const { container, root } = renderPage(Page)
        await flush()

        expect(container.textContent).toContain('Continue offline on this device')
        await click(container, 'Continue offline on this device')

        expect(container.textContent).toContain('landed=/local-start')
        root.unmount()
    })

    it('does not offer the device workspace on driver, office or partner login (AUTH-12)', async () => {
        h.caps = capabilities({ google: true })
        h.isSupabaseReachable.mockResolvedValue(false)
        for (const search of ['?mode=driver', '?mode=admin', '?mode=partner']) {
            const Page = await freshPage()
            const { container, root } = renderPage(Page, { pathname: '/login', search })
            await flush()

            expect(container.textContent).toContain('Continue with Google')
            expect(container.textContent).not.toContain('Continue offline on this device')
            root.unmount()
        }
    })

    it('agency login still offers the device workspace when the backend is down (AUTH-12)', async () => {
        h.caps = capabilities({ google: true })
        h.isSupabaseReachable.mockResolvedValue(false)
        const Page = await freshPage()
        const { container, root } = renderPage(Page, { pathname: '/login', search: '?mode=agency' })
        await flush()

        expect(container.textContent).toContain('Continue offline on this device')
        root.unmount()
    })

    it('hides the offline offer again once the connection comes back (AUTH-12)', async () => {
        h.caps = capabilities({ google: true })
        h.isSupabaseReachable.mockResolvedValue(false)
        const Page = await freshPage()
        const { container, root } = renderPage(Page)
        await flush()
        expect(container.textContent).toContain('Continue offline on this device')

        h.isSupabaseReachable.mockResolvedValue(true)
        await act(async () => {
            window.dispatchEvent(new Event('online'))
            await Promise.resolve()
        })
        await flush()

        expect(container.textContent).not.toContain('Continue offline on this device')
        root.unmount()
    })

    it('no-method maintenance card also navigates to /local-start', async () => {
        h.caps = capabilities()
        const Page = await freshPage()
        const { container, root } = renderPage(Page)
        await flush()

        await click(container, 'Start using TruckOpti on this device')

        expect(container.textContent).toContain('landed=/local-start')
        root.unmount()
    })

    it('invalid credentials keep the submit disabled and never call the password mutation', async () => {
        h.caps = capabilities({ password: true })
        const Page = await freshPage()
        const { container, root } = renderPage(Page, '/login?mode=office')
        await flush()

        setInputValue(container, 'input[autocomplete="username"]', 'ab')
        setInputValue(container, 'input[autocomplete="current-password"]', 'short')
        await flush()

        const submit = [...container.querySelectorAll('button')].find((b) =>
            (b.textContent ?? '').includes('Sign In with Password')
        )
        expect(submit).toBeTruthy()
        expect(submit!.disabled).toBe(true)
        expect(h.signInWithEmailPassword).not.toHaveBeenCalled()
        root.unmount()
    })

    it('wrong credentials surface the enumeration-safe error honestly', async () => {
        h.caps = capabilities({ password: true })
        const Page = await freshPage()
        // The page resolved its own module registry under resetModules: the
        // rejection must use THAT UserFacingError class for instanceof to hold.
        const { UserFacingError: FreshUserFacingError } = await import('../../utils/userFacingError')
        h.signInWithEmailPassword.mockRejectedValue(
            new FreshUserFacingError('Incorrect login ID, email, or password. Please try again.')
        )
        const { container, root } = renderPage(Page, '/login?mode=office')
        await flush()

        setInputValue(container, 'input[autocomplete="username"]', 'demo.office')
        setInputValue(container, 'input[autocomplete="current-password"]', 'wrong-password')
        await click(container, 'Sign In with Password')
        await flush()

        expect(h.signInWithEmailPassword).toHaveBeenCalledTimes(1)
        expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
            'Incorrect login ID, email, or password. Please try again.'
        )
        root.unmount()
    })

    it('valid credentials call the password sign-in mutation exactly once', async () => {
        h.caps = capabilities({ password: true })
        const Page = await freshPage()
        const { container, root } = renderPage(Page, '/login?mode=office')
        await flush()

        setInputValue(container, 'input[autocomplete="username"]', 'demo.office')
        setInputValue(container, 'input[autocomplete="current-password"]', 'correct-horse-battery')
        await click(container, 'Sign In with Password')
        await flush()

        expect(h.signInWithEmailPassword).toHaveBeenCalledTimes(1)
        expect(h.signInWithEmailPassword).toHaveBeenCalledWith('demo.office', 'correct-horse-battery')
        root.unmount()
    })
})

// Launch a11y audit item 1: the icon-only password visibility toggle has a state-dependent
// fixed accessible name (the label never changes) and exposes its pressed state with aria-pressed.
describe('LoginPage password visibility toggle (a11y audit item 1)', () => {
    it('keeps the fixed name Show password and reports the state with aria-pressed', async () => {
        h.caps = capabilities({ password: true })
        const Page = await freshPage()
        const { container, root } = renderPage(Page, '/login?mode=office')
        await flush()

        const passwordInput = container.querySelector('input[autocomplete="current-password"]') as HTMLInputElement
        const toggle = () => passwordInput.parentElement!.querySelector('button') as HTMLButtonElement

        expect(toggle().getAttribute('aria-label')).toBe('Show password')
        expect(toggle().getAttribute('aria-pressed')).toBe('false')
        expect(passwordInput.getAttribute('type')).toBe('password')

        act(() => toggle().click())

        expect(toggle().getAttribute('aria-label')).toBe('Show password')
        expect(toggle().getAttribute('aria-pressed')).toBe('true')
        expect(passwordInput.getAttribute('type')).toBe('text')
        root.unmount()
    })
})

// AUTH-2: the driver and agency register pages open /login?mode=... with the return path as
// router state. The login page saves that path and hands it on to every sign-in method, so the
// new driver or agency owner comes back to the registration form. A path saved by an earlier
// visit is cleared when /login opens with no state, so a later plain Login is not relabelled
// and does not land on a register page.
describe('LoginPage return path from a register page (AUTH-2)', () => {
    const RETURN_TO_KEY = 'truckopti-auth-return-to'
    const fromDriverRegister = { pathname: '/login', search: '?mode=driver', state: { from: { pathname: '/driver/register' } } }
    const fromAgencyRegister = { pathname: '/login', search: '?mode=agency', state: { from: { pathname: '/agency/register' } } }

    it('saves the path from router state', async () => {
        h.caps = capabilities({ google: true })
        const Page = await freshPage()
        const { root } = renderPage(Page, fromDriverRegister)
        await flush()
        expect(window.sessionStorage.getItem(RETURN_TO_KEY)).toBe('/driver/register')
        root.unmount()
    })

    it('passes the path from router state to Google sign-in', async () => {
        h.caps = capabilities({ google: true })
        const Page = await freshPage()
        const { container, root } = renderPage(Page, fromAgencyRegister)
        await flush()
        await click(container, 'Continue with Google')
        await flush()
        expect(h.signInWithGoogle).toHaveBeenCalledWith('/agency/register')
        root.unmount()
    })

    it('keeps the path through a password sign-in so the callback can use it', async () => {
        h.caps = capabilities({ password: true })
        h.signInWithEmailPassword.mockResolvedValue({ session: {} } as never)
        const Page = await freshPage()
        const { container, root } = renderPage(Page, fromDriverRegister)
        await flush()
        setInputValue(container, 'input[autocomplete="username"]', 'driver@example.com')
        setInputValue(container, 'input[autocomplete="current-password"]', 'correct-horse-battery')
        await click(container, 'Sign In with Password')
        await flush()
        expect(container.textContent).toContain('landed=/auth/callback')
        expect(window.sessionStorage.getItem(RETURN_TO_KEY)).toBe('/driver/register')
        root.unmount()
    })

    it('a plain Login with a stale saved path clears it and shows the normal login', async () => {
        h.caps = capabilities({ google: true })
        window.sessionStorage.setItem(RETURN_TO_KEY, '/driver/register')
        const Page = await freshPage()
        const { container, root } = renderPage(Page, '/login')
        await flush()
        expect(window.sessionStorage.getItem(RETURN_TO_KEY)).toBeNull()
        expect(container.textContent).toContain('Welcome Back')
        expect(container.textContent).not.toContain('Driver Login')
        await click(container, 'Continue with Google')
        await flush()
        expect(h.signInWithGoogle).not.toHaveBeenCalledWith('/driver/register')
        root.unmount()
    })

    it('a stale unsafe saved path is never used', async () => {
        h.caps = capabilities({ google: true })
        const Page = await freshPage()
        const { container, root } = renderPage(Page, { pathname: '/login', state: { from: { pathname: '//evil.example' } } })
        await flush()
        expect(window.sessionStorage.getItem(RETURN_TO_KEY)).toBeNull()
        expect(container.textContent).toContain('Welcome Back')
        root.unmount()
    })
})

// AUTH-6: a signed-in user who reaches /login (a slow callback, a Login link) is sent on to the
// saved return path or their role home instead of being left on the sign-in form.
describe('LoginPage sends a signed-in user on (AUTH-6)', () => {
    async function pageWithAuth(state: Record<string, unknown>) {
        h.caps = capabilities({ google: true })
        const Page = await freshPage()
        const { useAuthStore } = await import('../../stores/authStore')
        useAuthStore.setState(state as never)
        return Page
    }
    const cloudUser = (role: string) => ({
        user: { id: 'u-1', email: 'a@b.c', name: null, phone: null, phone_verified: false, google_linked: true, profile_picture: null, role },
        isAuthenticated: true,
        isLoading: false,
        authMode: 'supabase',
    })

    it('a signed-in driver on /login goes to the driver home', async () => {
        const Page = await pageWithAuth(cloudUser('driver'))
        const { container, root } = renderPage(Page, '/login')
        await flush()
        expect(container.textContent).toContain('landed=/driver/dashboard')
        root.unmount()
    })

    it('a signed-in user with a return path goes there and the path is used up', async () => {
        const Page = await pageWithAuth(cloudUser('user'))
        const { container, root } = renderPage(Page, { pathname: '/login', search: '?mode=driver', state: { from: { pathname: '/driver/register' } } })
        await flush()
        expect(container.textContent).toContain('landed=/driver/register')
        expect(window.sessionStorage.getItem('truckopti-auth-return-to')).toBeNull()
        root.unmount()
    })

    it('stays on the form while the auth state is still loading', async () => {
        const Page = await pageWithAuth({ ...cloudUser('driver'), isLoading: true })
        const { container, root } = renderPage(Page, '/login')
        await flush()
        expect(container.textContent).not.toContain('landed=')
        root.unmount()
    })
})

// AUTH-7: the driver login can be read in Hindi and offers the language switch.
describe('LoginPage driver surface in Hindi', () => {
    it('driver mode shows the switch and Hindi title, subtitle and register link', async () => {
        h.caps = capabilities({ email: true, google: true })
        const Page = await freshPage()
        const { useLanguageStore } = await import('../../stores/languageStore')
        const { container, root } = renderPage(Page, '/login?mode=driver')
        await flush()
        const toggle = container.querySelector('[data-testid="language-toggle"]') as HTMLButtonElement
        expect(toggle).not.toBeNull()
        await act(async () => { toggle.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
        expect(useLanguageStore.getState().language).toBe('hi')
        expect(container.textContent).toContain('ड्राइवर लॉग इन')
        expect(container.textContent).toContain('ड्राइवर के रूप में जुड़ना है?')
        expect(container.textContent).toContain('ड्राइवर पंजीकरण')
        useLanguageStore.setState({ language: 'en' })
        root.unmount()
    })

    it('the office surface has no language switch', async () => {
        h.caps = capabilities({ password: true })
        const Page = await freshPage()
        const { container, root } = renderPage(Page, '/login?mode=office')
        await flush()
        expect(container.querySelector('[data-testid="language-toggle"]')).toBeNull()
        root.unmount()
    })
})

// AUTH-10: the return path survives the trip from login to signup and to the OTP screen.
describe('LoginPage keeps the return path (AUTH-10)', () => {
    it('Create Account carries the invite path to signup', async () => {
        h.caps = capabilities({ email: true, google: true })
        const Page = await freshPage()
        const { container, root } = renderPage(Page, { pathname: '/login', state: { from: { pathname: '/invite/abc' } } })
        await flush()
        const link = [...container.querySelectorAll('a')].find((a) => a.textContent?.includes('Create Account')) as HTMLAnchorElement
        expect(link).toBeTruthy()
        await act(async () => { link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })) })
        expect(container.textContent).toContain('landed=/signup from=/invite/abc')
        root.unmount()
    })
})
