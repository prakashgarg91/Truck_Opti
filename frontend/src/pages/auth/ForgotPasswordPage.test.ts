import { createElement } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Forgot password (/forgot-password): heading, named submit and back controls, the
// invalid-identifier error, the success notice, and the password-sign-in-disabled notice.

const h = vi.hoisted(() => ({
    resetPasswordForEmail: vi.fn(),
    caps: { officePassword: { enabled: true } } as { officePassword: { enabled: boolean } },
}))

vi.mock('../../services/supabaseApi', () => ({
    authSupabaseApi: { resetPasswordForEmail: h.resetPasswordForEmail },
}))
vi.mock('../../lib/authSurfaceMethods', () => ({
    get authSurfaceMethods() {
        return h.caps
    },
}))
vi.mock('react-hot-toast', () => ({
    default: { success: vi.fn(), error: vi.fn() },
}))

import ForgotPasswordPage from './ForgotPasswordPage'

function renderPage() {
    return render(
        createElement(
            QueryClientProvider,
            { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) },
            createElement(
                MemoryRouter,
                { initialEntries: ['/forgot-password'] },
                createElement(
                    Routes,
                    null,
                    createElement(Route, { path: '/forgot-password', element: createElement(ForgotPasswordPage) }),
                    createElement(Route, { path: '/login', element: createElement('p', null, 'Login page') }),
                ),
            ),
        ),
    )
}

beforeEach(() => {
    h.caps = { officePassword: { enabled: true } }
})

afterEach(() => cleanup())

describe('ForgotPasswordPage', () => {
    it('renders the heading and named submit and back controls with the submit disabled when empty', () => {
        renderPage()

        expect(screen.getByRole('heading', { name: 'Reset Your Password' })).toBeTruthy()
        expect(screen.getByRole('button', { name: 'Back to login' })).toBeTruthy()
        const submit = screen.getByRole('button', { name: 'Send Reset Link' }) as HTMLButtonElement
        expect(submit.disabled).toBe(true)
    })

    it('shows a validation error for an invalid identifier and does not send', () => {
        renderPage()
        const input = screen.getByRole('textbox') as HTMLInputElement

        fireEvent.change(input, { target: { value: '!!' } })
        fireEvent.submit(input.closest('form') as HTMLFormElement)

        expect(screen.getByText(/Enter the email address on your account;/)).toBeTruthy()
        expect(input.getAttribute('aria-invalid')).toBe('true')
        expect(h.resetPasswordForEmail).not.toHaveBeenCalled()
    })

    it('sends the reset request and shows the inbox notice on success', async () => {
        h.resetPasswordForEmail.mockResolvedValue(undefined)
        renderPage()

        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'ada@example.com' } })
        fireEvent.click(screen.getByRole('button', { name: 'Send Reset Link' }))

        expect(await screen.findByText(/Check the inbox/)).toBeTruthy()
        expect(h.resetPasswordForEmail).toHaveBeenCalledWith('ada@example.com')
    })

    it('replaces the form with a status notice when password sign-in is disabled', () => {
        h.caps = { officePassword: { enabled: false } }
        renderPage()

        expect(screen.getByRole('status').textContent).toContain('password resets are unavailable')
        expect(screen.queryByRole('textbox')).toBeNull()
    })

    it('rejects a login ID before sending a reset request', () => {
        renderPage()
        const input = screen.getByRole('textbox') as HTMLInputElement

        fireEvent.change(input, { target: { value: 'ada_login' } })
        fireEvent.submit(input.closest('form') as HTMLFormElement)

        expect(input.getAttribute('aria-invalid')).toBe('true')
        expect(h.resetPasswordForEmail).not.toHaveBeenCalled()
    })
})
