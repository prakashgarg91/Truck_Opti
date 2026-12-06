import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '@supabase/supabase-js'

// Shared controllable fake of the Supabase client. The zustand store is a
// module singleton, so every test re-imports it after vi.resetModules().
const h = vi.hoisted(() => {
    const authCallbacks: Array<(event: string, session: unknown) => void> = []
    const tableData: Record<string, unknown> = {}
    // A PostgREST-style error per table. PostgREST reports failures in `error`
    // and does not throw, so the fake does the same.
    const tableError: Record<string, { message: string } | null> = {}
    const auth = {
        getSession: vi.fn(),
        onAuthStateChange: vi.fn(),
        signOut: vi.fn(),
    }
    const supabase = {
        auth,
        from: (table: string) => ({
            select: () => {
                // Chainable .eq().eq(): a list when awaited, one row via maybeSingle().
                const chain: Record<string, unknown> = {
                    eq: () => chain,
                    maybeSingle: async () => ({ data: tableData[table] ?? null, error: tableError[table] ?? null }),
                    then: (resolve: (v: unknown) => unknown) => resolve({ data: tableData[table] ?? [], error: tableError[table] ?? null }),
                }
                return chain
            },
            upsert: async () => ({ error: null }),
        }),
    }
    return { auth, authCallbacks, supabase, tableData, tableError }
})

vi.mock('../lib/supabase', () => ({
    supabase: h.supabase,
    isSupabaseConfigured: true,
    isSupabaseReachable: vi.fn(async () => true),
}))

function subscribeCapture() {
    h.auth.onAuthStateChange.mockImplementation(
        (cb: (event: string, session: unknown) => void) => {
            h.authCallbacks.push(cb)
            return { data: { subscription: { unsubscribe: () => {} } } }
        }
    )
}

function makeSession(overrides: {
    userId?: string
    email?: string
    userMetadata?: Record<string, unknown>
} = {}): Session {
    return {
        access_token: 'at-1',
        refresh_token: 'rt-1',
        token_type: 'bearer',
        expires_in: 3600,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        user: {
            id: overrides.userId ?? 'u-1',
            email: overrides.email ?? 'cloud@example.com',
            user_metadata: overrides.userMetadata ?? {},
            app_metadata: {},
            identities: [],
        },
    } as unknown as Session
}

function seedPersistedAuth(state: Record<string, unknown>) {
    window.localStorage.setItem('truckopti-auth', JSON.stringify({ state, version: 0 }))
}

const localProfile = {
    id: 'p-1',
    role: 'agency',
    company_name: 'Local Co',
    contact_name: 'Ravi',
    contact_phone: null,
}

const cloudUser = {
    id: 'u-1',
    email: 'cloud@example.com',
    name: 'Cloud User',
    phone: null,
    phone_verified: true,
    google_linked: false,
    profile_picture: null,
    role: 'user',
}

async function freshStore() {
    vi.resetModules()
    const { useAuthStore } = await import('../stores/authStore')
    return useAuthStore
}

beforeEach(() => {
    window.localStorage.clear()
    window.sessionStorage.clear()
    h.authCallbacks.length = 0
    for (const key of Object.keys(h.tableData)) delete h.tableData[key]
    for (const key of Object.keys(h.tableError)) delete h.tableError[key]
    h.auth.getSession.mockReset()
    h.auth.signOut.mockReset()
    h.auth.signOut.mockResolvedValue({ error: null })
    subscribeCapture()
})

describe('authStore', () => {
    describe('device-local identity', () => {
        it('loginLocal creates an isolated device-local session and logout never touches the network', async () => {
            const store = await freshStore()
            store.getState().loginLocal(localProfile as never)

            expect(store.getState().isAuthenticated).toBe(true)
            expect(store.getState().authMode).toBe('local')
            expect(store.getState().session).toBeNull()
            expect(store.getState().user?.id).toBe('local:p-1')

            await store.getState().logout()

            expect(h.auth.signOut).not.toHaveBeenCalled()
            expect(store.getState().isAuthenticated).toBe(false)
            expect(store.getState().user).toBeNull()
            expect(store.getState().authMode).toBe('supabase')
        })

        it('initialize restores a persisted device-local session when the cloud has none', async () => {
            seedPersistedAuth({ user: { ...cloudUser, id: 'local:p-1', role: 'agency' }, session: null, authMode: 'local' })
            h.auth.getSession.mockResolvedValue({ data: { session: null }, error: null })

            const store = await freshStore()
            await store.getState().initialize()

            expect(store.getState().isAuthenticated).toBe(true)
            expect(store.getState().authMode).toBe('local')
            expect(store.getState().user?.id).toBe('local:p-1')
        })

        it('initialize restores device-local access when the backend cannot be reached', async () => {
            seedPersistedAuth({ user: { ...cloudUser, id: 'local:p-1', role: 'agency' }, session: null, authMode: 'local' })
            h.auth.getSession.mockResolvedValue({
                data: { session: null },
                error: { message: 'Network request failed' },
            })

            const store = await freshStore()
            await store.getState().initialize()

            expect(store.getState().isAuthenticated).toBe(true)
            expect(store.getState().authMode).toBe('local')
        })

        it('initialize does not authenticate a persisted cloud identity when the backend is down', async () => {
            seedPersistedAuth({ user: cloudUser, session: null, authMode: 'supabase' })
            h.auth.getSession.mockResolvedValue({
                data: { session: null },
                error: { message: 'Network request failed' },
            })

            const store = await freshStore()
            await store.getState().initialize()

            expect(store.getState().isAuthenticated).toBe(false)
            expect(store.getState().authMode).toBe('supabase')
        })
    })

    describe('cloud identity from verified Supabase data', () => {
        it('resolves the app role from protected server tables, not client claims', async () => {
            h.tableData['users'] = { role: 'admin', login_id: 'L-1' }
            h.auth.getSession.mockResolvedValue({ data: { session: makeSession({ userMetadata: { role: 'admin' } }) }, error: null })

            const store = await freshStore()
            await store.getState().initialize()

            expect(store.getState().isAuthenticated).toBe(true)
            expect(store.getState().user?.role).toBe('admin')
        })

        it('falls back to least privilege when no server role exists, ignoring spoofed metadata', async () => {
            h.auth.getSession.mockResolvedValue({ data: { session: makeSession({ userMetadata: { role: 'admin' } }) }, error: null })

            const store = await freshStore()
            await store.getState().initialize()

            expect(store.getState().user?.role).toBe('user')
        })

        describe('agency role resolution', () => {
            async function signInAs() {
                h.auth.getSession.mockResolvedValue({ data: { session: makeSession() }, error: null })
                const store = await freshStore()
                await store.getState().initialize()
                return store.getState()
            }

            it('the agency owner is an agency user with every scope (owner)', async () => {
                h.tableData['transport_agencies'] = { id: 'a-1' }
                const state = await signInAs()
                expect(state.user?.role).toBe('agency')
                expect(state.isAgencyOwner).toBe(true)
                expect(state.agencyScopes).toEqual([])
            })

            it('an active staff member resolves to the agency role with their scopes', async () => {
                h.tableData['agency_memberships'] = [{ scope: 'dispatcher' }]
                const state = await signInAs()
                expect(state.user?.role).toBe('agency')
                expect(state.isAgencyOwner).toBe(false)
                expect(state.agencyScopes).toEqual(['dispatcher'])
            })

            it('de-duplicates scopes and ignores malformed rows', async () => {
                h.tableData['agency_memberships'] = [{ scope: 'finance' }, { scope: 'finance' }, { scope: null }, {}]
                const state = await signInAs()
                expect(state.agencyScopes).toEqual(['finance'])
            })

            it('a revoked member or a member of a suspended agency reads no membership row (RLS) and stays a plain user', async () => {
                h.tableData['agency_memberships'] = []
                const state = await signInAs()
                expect(state.user?.role).toBe('user')
                expect(state.agencyScopes).toEqual([])
            })

            it('a user with no agency at all stays a plain user', async () => {
                const state = await signInAs()
                expect(state.user?.role).toBe('user')
            })

            it('the owner wins over a staff row, and an admin wins over both', async () => {
                h.tableData['transport_agencies'] = { id: 'a-1' }
                h.tableData['agency_memberships'] = [{ scope: 'viewer' }]
                expect((await signInAs()).isAgencyOwner).toBe(true)
                h.tableData['users'] = { role: 'admin' }
                expect((await signInAs()).user?.role).toBe('admin')
            })

            it('logout resets the staff scopes', async () => {
                h.tableData['agency_memberships'] = [{ scope: 'viewer' }]
                h.auth.getSession.mockResolvedValue({ data: { session: makeSession() }, error: null })
                const store = await freshStore()
                await store.getState().initialize()
                await store.getState().logout()
                expect(store.getState().agencyScopes).toEqual([])
                expect(store.getState().isAgencyOwner).toBe(true)
            })
        })

        it('login marks the identity as cloud', async () => {
            const store = await freshStore()
            store.getState().login(cloudUser as never, makeSession())

            expect(store.getState().authMode).toBe('supabase')
            expect(store.getState().isAuthenticated).toBe(true)
        })
    })

    describe('role lookup outcome', () => {
        async function signInWithSession() {
            h.auth.getSession.mockResolvedValue({ data: { session: makeSession() }, error: null })
            const store = await freshStore()
            await store.getState().initialize()
            return store
        }

        it.each([
            { name: 'admin', seed: () => { h.tableData['users'] = { role: 'admin' } }, role: 'admin' },
            { name: 'agency owner', seed: () => { h.tableData['transport_agencies'] = { id: 'a-1' } }, role: 'agency' },
            { name: 'agency staff', seed: () => { h.tableData['agency_memberships'] = [{ scope: 'dispatcher' }] }, role: 'agency' },
            { name: 'driver', seed: () => { h.tableData['drivers'] = { id: 'd-1' } }, role: 'driver' },
            { name: 'customer (no role row)', seed: () => {}, role: 'user' },
        ])('a successful lookup resolves $name to role $role with no access error', async ({ seed, role }) => {
            seed()
            const store = await signInWithSession()

            expect(store.getState().user?.role).toBe(role)
            expect(store.getState().accessError).toBeNull()
            expect(store.getState().isAuthenticated).toBe(true)
        })

        // AUTH-3: an account that already holds two agency or driver rows (a double registration
        // submit before the one-profile guard) must still get its role, not "Account access unavailable".
        // supabase-js maybeSingle() reports more than one row as PGRST116.
        it.each([
            { table: 'transport_agencies', role: 'agency' },
            { table: 'drivers', role: 'driver' },
        ])('duplicate $table rows (PGRST116) still resolve the $role role', async ({ table, role }) => {
            h.tableError[table] = { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } as never
            const store = await signInWithSession()

            expect(store.getState().user?.role).toBe(role)
            expect(store.getState().accessError).toBeNull()
        })

        it('no role row in any table is the customer role, and only a successful lookup gives that', async () => {
            const store = await signInWithSession()

            expect(store.getState().user?.role).toBe('user')
            expect(store.getState().accessError).toBeNull()
        })

        it.each(['users', 'transport_agencies', 'drivers', 'agency_memberships'])(
            'a failed %s lookup is not the customer role and surfaces a recoverable error',
            async (table) => {
                h.tableError[table] = { message: 'Network request failed' }
                const store = await signInWithSession()

                expect(store.getState().user?.role).not.toBe('user')
                expect(store.getState().user?.role).toBe('unresolved')
                expect(store.getState().accessError).toBe('role_lookup_failed')
                expect(store.getState().isAuthenticated).toBe(true)
            },
        )

        it('a failed lookup keeps the role the same user already had', async () => {
            seedPersistedAuth({ user: { ...cloudUser, role: 'driver' }, session: null, authMode: 'supabase' })
            h.tableError['drivers'] = { message: 'Network request failed' }
            h.auth.getSession.mockResolvedValue({ data: { session: makeSession() }, error: null })

            const store = await freshStore()
            await store.getState().initialize()

            expect(store.getState().user?.role).toBe('driver')
            expect(store.getState().accessError).toBeNull()
            expect(store.getState().isAuthenticated).toBe(true)
        })

        it('a failed lookup does not inherit the role of a different persisted user', async () => {
            seedPersistedAuth({ user: { ...cloudUser, id: 'someone-else', role: 'agency' }, session: null, authMode: 'supabase' })
            h.tableError['users'] = { message: 'Network request failed' }
            h.auth.getSession.mockResolvedValue({ data: { session: makeSession() }, error: null })

            const store = await freshStore()
            await store.getState().initialize()

            expect(store.getState().user?.role).toBe('unresolved')
            expect(store.getState().accessError).toBe('role_lookup_failed')
        })

        it('retryAccess re-runs the lookup and clears the error once it succeeds', async () => {
            h.tableError['drivers'] = { message: 'Network request failed' }
            const store = await signInWithSession()
            expect(store.getState().accessError).toBe('role_lookup_failed')

            delete h.tableError['drivers']
            h.tableData['drivers'] = { id: 'd-1' }
            await store.getState().retryAccess()

            expect(store.getState().user?.role).toBe('driver')
            expect(store.getState().accessError).toBeNull()
        })

        it('logout clears the access error', async () => {
            h.tableError['users'] = { message: 'Network request failed' }
            const store = await signInWithSession()
            expect(store.getState().accessError).toBe('role_lookup_failed')

            await store.getState().logout()

            expect(store.getState().accessError).toBeNull()
        })
    })

    describe('cloud/local switching and auth events', () => {
        it('a cloud sign-in while a local session is active switches identity to the cloud user', async () => {
            h.auth.getSession.mockResolvedValue({ data: { session: null }, error: null })

            const store = await freshStore()
            store.getState().loginLocal(localProfile as never)
            await store.getState().initialize()

            const session = makeSession()
            for (const cb of [...h.authCallbacks]) cb('SIGNED_IN', session)

            // The store's auth-event handler resolves the user asynchronously.
            await vi.waitFor(() => {
                expect(store.getState().isAuthenticated).toBe(true)
                expect(store.getState().authMode).toBe('supabase')
                expect(store.getState().user?.id).toBe('u-1')
            })
            expect(store.getState().session).toBe(session)
        })

        it('TOKEN_REFRESHED keeps the session fresh and the identity cloud-backed', async () => {
            h.auth.getSession.mockResolvedValue({ data: { session: null }, error: null })

            const store = await freshStore()
            await store.getState().initialize()

            const session = makeSession()
            for (const cb of [...h.authCallbacks]) cb('TOKEN_REFRESHED', session)

            await vi.waitFor(() => {
                expect(store.getState().isAuthenticated).toBe(true)
                expect(store.getState().session).toBe(session)
                expect(store.getState().authMode).toBe('supabase')
            })
        })

        it('SIGNED_OUT from a revoked or expired cloud session clears cloud state', async () => {
            h.auth.getSession.mockResolvedValue({ data: { session: makeSession() }, error: null })

            const store = await freshStore()
            await store.getState().initialize()
            expect(store.getState().isAuthenticated).toBe(true)

            for (const cb of [...h.authCallbacks]) cb('SIGNED_OUT', null)

            expect(store.getState().isAuthenticated).toBe(false)
            expect(store.getState().user).toBeNull()
            expect(store.getState().session).toBeNull()
        })

        it('a revoked cloud session does not evict an active device-local session', async () => {
            h.auth.getSession.mockResolvedValue({ data: { session: null }, error: null })

            const store = await freshStore()
            store.getState().loginLocal(localProfile as never)
            await store.getState().initialize()

            for (const cb of [...h.authCallbacks]) cb('SIGNED_OUT', null)

            expect(store.getState().authMode).toBe('local')
            expect(store.getState().isAuthenticated).toBe(true)
            expect(store.getState().user?.id).toBe('local:p-1')
        })
    })

    describe('logout', () => {
        it('cloud logout calls Supabase sign-out and clears state', async () => {
            const store = await freshStore()
            store.getState().login(cloudUser as never, makeSession())

            await store.getState().logout()

            expect(h.auth.signOut).toHaveBeenCalled()
            expect(store.getState().isAuthenticated).toBe(false)
            expect(store.getState().user).toBeNull()
        })

        it('offline logout still ends the session locally, including the persisted Supabase token', async () => {
            window.localStorage.setItem('sb-demo-ref-auth-token', 'stored-session')
            window.localStorage.setItem('sb-demo-ref-code-verifier', 'pkce-verifier')

            const store = await freshStore()
            store.getState().login(cloudUser as never, makeSession())
            h.auth.signOut.mockResolvedValue({ error: { message: 'Network request failed' } })

            await store.getState().logout()

            expect(store.getState().isAuthenticated).toBe(false)
            expect(store.getState().user).toBeNull()
            expect(window.localStorage.getItem('sb-demo-ref-auth-token')).toBeNull()
            expect(window.localStorage.getItem('sb-demo-ref-code-verifier')).toBeNull()
        })
    })
})
