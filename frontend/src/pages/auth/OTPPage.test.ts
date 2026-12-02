import { createElement } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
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
