import { createElement } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// OTP verification (/otp): heading, six named digit inputs, the disabled verify action,
// the resend countdown, the failed-verification path, and redirect when no contact exists.

const api = vi.hoisted(() => ({
    verifyEmailOtp: vi.fn(),
    verifyPhoneOtp: vi.fn(),
    signInWithEmail: vi.fn(),
    signUpWithEmail: vi.fn(),
    signInWithPhone: vi.fn(),
}))

vi.mock('../../services/supabaseApi', () => ({
    authSupabaseApi: api,
}))
vi.mock('../../stores/authStore', () => ({
    useAuthStore: () => ({ pendingPhone: null }),
}))
vi.mock('react-hot-toast', () => ({
    default: { success: vi.fn(), error: vi.fn() },
}))

import OTPPage from './OTPPage'

function renderAt(state: Record<string, unknown> | undefined) {
    return render(
        createElement(
            QueryClientProvider,
            { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) },
            createElement(
                MemoryRouter,
                { initialEntries: [{ pathname: '/otp', state }] },
                createElement(
                    Routes,
                    null,
                    createElement(Route, { path: '/otp', element: createElement(OTPPage) }),
                    createElement(Route, { path: '/login', element: createElement('p', null, 'Login page') }),
                    createElement(Route, { path: '/auth/callback', element: createElement('p', null, 'Callback page') }),
                ),
            ),
        ),
    )
}

beforeEach(() => {
    vi.mocked(toast.error).mockClear()
})

afterEach(() => cleanup())

describe('OTPPage', () => {
    it('renders the email heading, six named digit inputs and a disabled verify action', () => {
        renderAt({ channel: 'email', contact: 'ada@example.com' })

        expect(screen.getByRole('heading', { name: 'Verify Your Email' })).toBeTruthy()
        for (let i = 1; i <= 6; i++) {
            expect(screen.getByLabelText(`Digit ${i}`)).toBeTruthy()
        }
        const verify = screen.getByRole('button', { name: 'Verify OTP' }) as HTMLButtonElement
        expect(verify.disabled).toBe(true)
        expect(screen.getByText(/Resend OTP in/)).toBeTruthy()
    })

    it('shows the failed-verification path when the code is rejected', async () => {
        api.verifyEmailOtp.mockRejectedValue(new Error('Token has expired'))
        renderAt({ channel: 'email', contact: 'ada@example.com' })

        for (let i = 1; i <= 6; i++) {
            fireEvent.change(screen.getByLabelText(`Digit ${i}`), { target: { value: String(i) } })
        }

        await waitFor(() => expect(toast.error).toHaveBeenCalled())
        expect(api.verifyEmailOtp).toHaveBeenCalledWith('ada@example.com', '123456')
    })

    it('redirects to the login page when there is no pending contact', async () => {
        renderAt({ channel: 'email' })

        expect(await screen.findByText('Login page')).toBeTruthy()
    })
})

// AUTH-10: Back keeps the sign-in mode and return path instead of dropping to bare /login.
const Where = () => {
    const location = useLocation()
    const from = (location.state as { from?: { pathname?: string } } | null)?.from?.pathname ?? ''
    return createElement('p', null, `at=${location.pathname}${location.search} from=${from}`)
}

function renderWithProbe(state: Record<string, unknown>) {
    return render(
        createElement(
            QueryClientProvider,
            { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) },
            createElement(
                MemoryRouter,
                { initialEntries: [{ pathname: '/otp', state }] },
                createElement(
                    Routes,
                    null,
                    createElement(Route, { path: '/otp', element: createElement(OTPPage) }),
                    createElement(Route, { path: '*', element: createElement(Where) }),
                ),
            ),
        ),
    )
}

describe('OTPPage Back (AUTH-10)', () => {
    it('returns to the same login mode with the return path', () => {
        renderWithProbe({ channel: 'email', contact: 'ada@example.com', returnTo: '/invite/abc', mode: 'driver' })
        fireEvent.click(screen.getByRole('button', { name: /Back/ }))
        expect(screen.getByText('at=/login?mode=driver from=/invite/abc')).toBeTruthy()
    })

    it('returns a signup code to signup, and ignores an unknown mode or unsafe path', () => {
        renderWithProbe({ channel: 'email', contact: 'ada@example.com', isSignup: true, returnTo: '//evil.example', mode: 'x"y' })
        fireEvent.click(screen.getByRole('button', { name: /Back/ }))
        expect(screen.getByText('at=/signup from=')).toBeTruthy()
    })
})
