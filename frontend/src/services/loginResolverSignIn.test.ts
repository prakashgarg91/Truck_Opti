import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
    invoke: vi.fn(),
    rpc: vi.fn(),
    signInWithPassword: vi.fn(),
    resetPasswordForEmail: vi.fn(),
}))

vi.mock('../lib/supabase', () => ({
    supabase: {
        functions: { invoke: h.invoke },
        rpc: h.rpc,
        auth: {
            signInWithPassword: h.signInWithPassword,
            resetPasswordForEmail: h.resetPasswordForEmail,
        },
    },
    isSupabaseConfigured: true,
    isSupabaseReachable: vi.fn(async () => true),
}))

import { authSupabaseApi } from './supabaseApi'
import { UserFacingError } from '../utils/userFacingError'

// Mirrors supabase-js FunctionsHttpError: the HTTP response sits on `context`.
const httpError = (status: number) =>
    Object.assign(new Error('Edge Function returned a non-2xx status code'), {
        name: 'FunctionsHttpError',
        context: { status },
    })

beforeEach(() => {
    h.invoke.mockReset()
    h.rpc.mockReset()
    h.signInWithPassword.mockReset()
    h.resetPasswordForEmail.mockReset()
    h.signInWithPassword.mockResolvedValue({ session: { access_token: 'token' }, user: { id: 'u1' } })
    h.resetPasswordForEmail.mockResolvedValue({ data: {}, error: null })
})

describe('login ID resolution through the resolve-login-identifier Edge Function', () => {
    it('sends a login ID to the function, never to the RPC, and signs in with the returned email', async () => {
        h.invoke.mockResolvedValue({ data: { email: 'Driver@Example.com' }, error: null })

        await authSupabaseApi.signInWithEmailPassword('  TRK-001 ', 'secret-pass')

        expect(h.invoke).toHaveBeenCalledTimes(1)
        expect(h.invoke).toHaveBeenCalledWith('resolve-login-identifier', {
            body: { identifier: 'trk-001' },
        })
        expect(h.rpc).not.toHaveBeenCalled()
        expect(h.signInWithPassword).toHaveBeenCalledWith({
            email: 'driver@example.com',
            password: 'secret-pass',
        })
    })

    it('skips the lookup entirely for email input and lowercases it', async () => {
        await authSupabaseApi.signInWithEmailPassword('  Driver@Example.com ', 'secret-pass')

        expect(h.invoke).not.toHaveBeenCalled()
        expect(h.rpc).not.toHaveBeenCalled()
        expect(h.signInWithPassword).toHaveBeenCalledWith({
            email: 'driver@example.com',
            password: 'secret-pass',
        })
    })

    it('gives the generic incorrect-credentials message for an unknown login ID and does not try to sign in', async () => {
        h.invoke.mockResolvedValue({ data: { email: null }, error: null })

        const attempt = authSupabaseApi.signInWithEmailPassword('trk-999', 'secret-pass')

        await expect(attempt).rejects.toBeInstanceOf(UserFacingError)
        await expect(attempt).rejects.toThrow('Incorrect login ID, email, or password. Please try again.')
        expect(h.signInWithPassword).not.toHaveBeenCalled()
    })

    it('treats an unknown login ID as a silent no-op for password reset, as before', async () => {
        h.invoke.mockResolvedValue({ data: { email: null }, error: null })

        await expect(authSupabaseApi.resetPasswordForEmail('trk-999')).resolves.toBeUndefined()
        expect(h.resetPasswordForEmail).not.toHaveBeenCalled()
    })

    it('resets the password for a known login ID', async () => {
        h.invoke.mockResolvedValue({ data: { email: 'driver@example.com' }, error: null })

        await authSupabaseApi.resetPasswordForEmail('trk-001')

        expect(h.resetPasswordForEmail).toHaveBeenCalledWith('driver@example.com', {
            redirectTo: `${window.location.origin}/reset-password`,
        })
    })

    it('shows the rate-limit message when the function answers 429', async () => {
        h.invoke.mockResolvedValue({ data: null, error: httpError(429) })

        const attempt = authSupabaseApi.signInWithEmailPassword('trk-001', 'secret-pass')

        await expect(attempt).rejects.toThrow('Too many sign-in attempts. Please wait a few minutes and try again.')
        expect(h.signInWithPassword).not.toHaveBeenCalled()
    })

    it('treats a 400 (identifier not shaped like a login ID) as not found, like the old RPC returning no row', async () => {
        h.invoke.mockResolvedValue({ data: null, error: httpError(400) })

        await expect(authSupabaseApi.resetPasswordForEmail('a b')).resolves.toBeUndefined()
        await expect(authSupabaseApi.signInWithEmailPassword('a b', 'secret-pass')).rejects.toThrow(
            'Incorrect login ID, email, or password. Please try again.'
        )
    })

    it('shows the lookup-unavailable message on a server failure and never reaches sign-in', async () => {
        h.invoke.mockResolvedValue({ data: null, error: httpError(503) })

        await expect(authSupabaseApi.signInWithEmailPassword('trk-001', 'secret-pass')).rejects.toThrow(
            'Unable to resolve this login ID right now. Please try again later.'
        )
        expect(h.signInWithPassword).not.toHaveBeenCalled()
    })

    it('shows the lookup-unavailable message when the function cannot be reached', async () => {
        h.invoke.mockResolvedValue({ data: null, error: new Error('Failed to fetch') })

        await expect(authSupabaseApi.resetPasswordForEmail('trk-001')).rejects.toThrow(
            'Unable to resolve this login ID right now. Please try again later.'
        )
        expect(h.resetPasswordForEmail).not.toHaveBeenCalled()
    })
})
