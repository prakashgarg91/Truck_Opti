import { createElement } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Reset password (/reset-password): preparing, invalid-link, and ready states, plus the
// named form controls and the mismatch and weak-password validation. Supabase is mocked.

const h = vi.hoisted(() => ({
    getSession: vi.fn(),
    setSession: vi.fn(),
    updatePassword: vi.fn(),
    signOut: vi.fn(),
}))

vi.mock('../../lib/supabase', () => ({
    supabase: { auth: { getSession: h.getSession, setSession: h.setSession } },
}))
vi.mock('../../services/supabaseApi', () => ({
    authSupabaseApi: { updatePassword: h.updatePassword, signOut: h.signOut },
}))
vi.mock('react-hot-toast', () => ({
    default: { success: vi.fn(), error: vi.fn() },
}))

import ResetPasswordPage from './ResetPasswordPage'

function renderPage() {
    return render(
        createElement(
            QueryClientProvider,
            { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) },
            createElement(
                MemoryRouter,
                { initialEntries: ['/reset-password'] },
                createElement(
                    Routes,
                    null,
                    createElement(Route, { path: '/reset-password', element: createElement(ResetPasswordPage) }),
                    createElement(Route, { path: '/forgot-password', element: createElement('p', null, 'Forgot page') }),
                    createElement(Route, { path: '/login', element: createElement('p', null, 'Login page') }),
                ),
            ),
        ),
    )
}

beforeEach(() => {
    h.getSession.mockResolvedValue({ data: { session: { user: { id: 'user-1' } } }, error: null })
    h.updatePassword.mockResolvedValue(undefined)
    h.signOut.mockResolvedValue(undefined)
})

afterEach(() => cleanup())

describe('ResetPasswordPage', () => {
    it('shows the preparing state while the reset link is verified', () => {
        h.getSession.mockReturnValue(new Promise(() => {}))
        renderPage()

        expect(screen.getByRole('heading', { name: 'Preparing Secure Reset' })).toBeTruthy()
    })

    it('shows the unavailable state with a request-new-link action for an expired link', async () => {
        h.getSession.mockResolvedValue({ data: { session: null }, error: null })
        renderPage()

        expect(await screen.findByRole('heading', { name: 'Reset Link Unavailable' })).toBeTruthy()
        expect(screen.getByRole('button', { name: 'Request New Reset Link' })).toBeTruthy()
        expect(screen.getByRole('link', { name: 'Back to Login' })).toBeTruthy()
    })

    it('renders labelled password fields, show toggles and a named submit in the ready state', async () => {
        renderPage()

        expect(await screen.findByRole('heading', { name: 'Set a New Password' })).toBeTruthy()
        expect(screen.getByLabelText('New Password')).toBeTruthy()
        expect(screen.getByLabelText('Confirm Password')).toBeTruthy()
        expect(screen.getAllByRole('button', { name: 'Show password' }).length).toBe(2)
        expect(screen.getByRole('button', { name: 'Update Password' })).toBeTruthy()
    })

    it('blocks submission when the passwords do not match', async () => {
        renderPage()
        await screen.findByRole('heading', { name: 'Set a New Password' })

        fireEvent.change(screen.getByLabelText('New Password'), { target: { value: 'Abcdef12' } })
        fireEvent.change(screen.getByLabelText('Confirm Password'), { target: { value: 'Abcdef13' } })
        fireEvent.click(screen.getByRole('button', { name: 'Update Password' }))

        expect(screen.getByText('Passwords do not match')).toBeTruthy()
        expect(h.updatePassword).not.toHaveBeenCalled()
    })

    it('rejects a weak password with the schema message', async () => {
        renderPage()
        await screen.findByRole('heading', { name: 'Set a New Password' })

        fireEvent.change(screen.getByLabelText('New Password'), { target: { value: 'short' } })
        fireEvent.change(screen.getByLabelText('Confirm Password'), { target: { value: 'short' } })
        fireEvent.click(screen.getByRole('button', { name: 'Update Password' }))

        expect(screen.getByText('Password must be at least 8 characters')).toBeTruthy()
        expect(h.updatePassword).not.toHaveBeenCalled()
    })
})
