import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { supabase } from '../lib/supabase'
import type { Session, Subscription } from '@supabase/supabase-js'
import { logger } from '../utils/logger'
import type { LocalAgencyProfile } from '../services/localApi'

// Store the auth subscription for potential cleanup
let authSubscription: Subscription | null = null

/**
 * Remove the Supabase client's persisted session from browser storage.
 *
 * supabase-js only removes its stored session in signOut() when the server
 * revoke succeeds (or fails with 401/403/404); on an unreachable backend it
 * returns an error and keeps the session, which would resurrect the login on
 * the next boot. This mirrors the client's own storage keys (sb-*-auth-token,
 * sb-*-code-verifier) so offline logout still ends the session on this device.
 */
function clearPersistedSupabaseSession(): void {
  try {
    for (const key of Object.keys(window.localStorage)) {
      if (key.startsWith('sb-') && (key.endsWith('-auth-token') || key.endsWith('-code-verifier'))) {
        window.localStorage.removeItem(key)
      }
    }
  } catch (err) {
    logger.error('Error clearing persisted Supabase session:', err)
  }
}

interface AppUser {
  id: string
  email: string
  login_id?: string | null
  name: string | null
  phone: string | null
  phone_verified: boolean
  google_linked: boolean
  profile_picture: string | null
  role: string
  user_metadata?: {
    avatar_url?: string
    full_name?: string
    location_sharing?: boolean
    notification_prefs?: {
      sms: boolean
      push: boolean
      email: boolean
    }
    company?: {
      name?: string
      gstin?: string
      address?: string
      address_line1?: string
      address_line2?: string
      city?: string
      state?: string
      pincode?: string
      [key: string]: string | undefined
    }
  }
}

interface AuthState {
  user: AppUser | null
  session: Session | null
  isLoading: boolean
  isAuthenticated: boolean
  pendingPhone: string | null
  /** 'local' = device-held agency profile (offline-first, no backend). Supabase flows untouched. */
  authMode: 'supabase' | 'local'
  /** Agency owner (every scope). Staff members are false; non-agency identities keep the default. */
  isAgencyOwner: boolean
  /** Active staff scopes of a non-owner agency member (dispatcher, fleet_manager, finance, viewer). */
  agencyScopes: string[]
  /**
   * Set when the role lookup failed and no earlier role was known. `user.role` is then
   * UNRESOLVED_ROLE. The UI must show a retry / sign-out state, never a customer page.
   */
  accessError: AuthAccessError

  // Actions
  initialize: () => Promise<void>
  /** Re-run the role lookup for the current Supabase session (retry after a failure). */
  retryAccess: () => Promise<void>
  setUser: (user: AppUser) => void
  setSession: (session: Session | null) => void
  setPendingPhone: (phone: string | null) => void
  login: (user: AppUser, session: Session) => void
  loginLocal: (profile: LocalAgencyProfile) => void
  logout: () => Promise<void>
  updateUser: (updates: Partial<AppUser>) => void
  setIsLoading: (loading: boolean) => void
}

export interface AppAccess {
  role: string
  /** true for the agency owner (and for every non-agency identity, where it is not consulted). */
  isAgencyOwner: boolean
  /** Active staff scopes of a non-owner member; empty for an owner (owner = every scope). */
  agencyScopes: string[]
}

/**
 * Role written to `user.role` when the lookup failed and no earlier role is known.
 * It is not a real role: every role gate denies it, and the UI must show the
 * retry / sign-out state (`accessError`) instead of any customer page.
 */
export const UNRESOLVED_ROLE = 'unresolved'

const KNOWN_ROLES: readonly string[] = ['admin', 'agency', 'driver', 'user']

/** Thrown when the role tables could not be read. It is not the same as "no role". */
export class RoleLookupError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RoleLookupError'
  }
}

interface PriorAccess {
  user: AppUser | null
  isAgencyOwner: boolean
  agencyScopes: string[]
}

/** supabase-js maybeSingle() over more than one row (PostgREST PGRST116). */
function isMultipleRows(error: unknown): boolean {
  return !!error && typeof error === 'object' && (error as { code?: unknown }).code === 'PGRST116'
}

/**
 * Resolve the app role and agency access of a signed-in user.
 *
 * 'agency' is granted to the agency OWNER (transport_agencies.user_id) and to an
 * ACTIVE staff member of an operational agency (public.agency_memberships). RLS
 * (agency_memberships_select, 20261011000000) returns a member only their own
 * ACTIVE row while the agency is operational, so a revoked member or a member of
 * a suspended agency reads nothing here and falls through to a plain user.
 */
export async function resolveAppAccess(authUser: Session['user']): Promise<AppAccess> {
  try {
    const [roleResult, agencyResult, driverResult, memberResult] = await Promise.all([
      supabase
        .from('users')
        .select('role, login_id')
        .eq('id', authUser.id)
        .maybeSingle(),
      supabase
        .from('transport_agencies')
        .select('id')
        .eq('user_id', authUser.id)
        .maybeSingle(),
      supabase
        .from('drivers')
        .select('id')
        .eq('user_id', authUser.id)
        .maybeSingle(),
      supabase
        .from('agency_memberships')
        .select('scope')
        .eq('user_id', authUser.id)
        .eq('status', 'active'),
    ])

    // AUTH-3: an account that registered twice before the one-profile guard
    // (20261211010000) holds two rows; maybeSingle() then reports PGRST116
    // ("multiple rows"). That still means the profile exists.
    const hasAgency = !!agencyResult.data?.id || isMultipleRows(agencyResult.error)
    const hasDriver = !!driverResult.data?.id || isMultipleRows(driverResult.error)

    // PostgREST reports failures in `error` instead of throwing. A failed lookup
    // must never be read as "no row": that would grant the customer role.
    const failed = [roleResult, agencyResult, driverResult, memberResult].find((r) => r.error && !isMultipleRows(r.error))
    if (failed) {
      throw new RoleLookupError(failed.error?.message ?? 'role lookup returned an error')
    }

    if (roleResult.data?.role === 'admin') {
      return { role: 'admin', isAgencyOwner: true, agencyScopes: [] }
    }

    if (hasAgency) {
      return { role: 'agency', isAgencyOwner: true, agencyScopes: [] }
    }

    const scopes = Array.isArray(memberResult?.data)
      ? Array.from(new Set((memberResult.data as Array<{ scope?: unknown }>)
        .map((row) => row.scope)
        .filter((scope): scope is string => typeof scope === 'string' && scope.length > 0)))
      : []
    if (scopes.length > 0) {
      return { role: 'agency', isAgencyOwner: false, agencyScopes: scopes }
    }

    if (hasDriver || roleResult.data?.role === 'driver') {
      return { role: 'driver', isAgencyOwner: true, agencyScopes: [] }
    }
  } catch (err) {
    // Unknown access is not customer access: surface the failure to the caller.
    throw err instanceof RoleLookupError ? err : new RoleLookupError(String(err))
  }

  // Successful lookups only: no admin/agency/driver row means the customer role.
  return { role: 'user', isAgencyOwner: true, agencyScopes: [] }
}

/**
 * Sync user profile to public.users table
 * Called on auth state change to ensure profile exists
 */
async function syncUserProfile(
  session: Session | null,
  prior: PriorAccess,
): Promise<{ user: AppUser; access: AppAccess; accessError: AuthAccessError } | null> {
  if (!session?.user) return null

  const authUser = session.user
  const metadata = authUser.user_metadata || {}

  // Determine if signed in via Google
  const isGoogleAuth = authUser.app_metadata?.provider === 'google' ||
    authUser.identities?.some(i => i.provider === 'google')

  // Upsert user profile WITHOUT role (never overwrite role via sync)
  const upsertData = {
    id: authUser.id,
    email: authUser.email || '',
    name: metadata.full_name || metadata.name || null,
    phone: authUser.phone || metadata.phone || null,
    phone_verified: !!authUser.phone_confirmed_at,
    google_linked: !!isGoogleAuth,
    profile_picture: metadata.avatar_url || metadata.picture || null,
  }

  try {
    // Upsert user profile to public.users — role column is NOT included so it is preserved
    const { error } = await supabase
      .from('users')
      .upsert(upsertData, {
        onConflict: 'id',
        ignoreDuplicates: false
      })

    if (error) {
      logger.error('Failed to sync user profile:', error)
    }
  } catch (err) {
    logger.error('Error syncing user profile:', err)
  }

  let loginId: string | null = null

  try {
    const { data } = await supabase
      .from('users')
      .select('login_id')
      .eq('id', authUser.id)
      .maybeSingle()

    loginId = data?.login_id ?? null
  } catch (err) {
    logger.error('Error loading user login ID:', err)
  }

  let access: AppAccess
  let accessError: AuthAccessError = null
  try {
    access = await resolveAppAccess(authUser)
  } catch (err) {
    logger.error('Role lookup failed; access not granted:', err)
    const priorUser = prior.user
    if (priorUser && priorUser.id === authUser.id && KNOWN_ROLES.includes(priorUser.role)) {
      // Keep the role this same user already had from a successful lookup.
      access = {
        role: priorUser.role,
        isAgencyOwner: prior.isAgencyOwner,
        agencyScopes: prior.agencyScopes,
      }
    } else {
      access = { role: UNRESOLVED_ROLE, isAgencyOwner: true, agencyScopes: [] }
      accessError = 'role_lookup_failed'
    }
  }

  const userData = {
    id: authUser.id,
    email: authUser.email || '',
    login_id: loginId,
    name: metadata.full_name || metadata.name || null,
    phone: authUser.phone || metadata.phone || null,
    phone_verified: !!authUser.phone_confirmed_at,
    google_linked: !!isGoogleAuth,
    profile_picture: metadata.avatar_url || metadata.picture || null,
    user_metadata: metadata,
    role: access.role
  }

  return { user: userData, access, accessError }
}

/** 'role_lookup_failed': the role tables could not be read and no earlier role is known. */
export type AuthAccessError = 'role_lookup_failed' | null

function priorAccessOf(state: { user: AppUser | null; isAgencyOwner: boolean; agencyScopes: string[] }): PriorAccess {
  return { user: state.user, isAgencyOwner: state.isAgencyOwner, agencyScopes: state.agencyScopes }
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => ({
      user: null,
      session: null,
      isLoading: true,
      isAuthenticated: false,
      pendingPhone: null,
      authMode: 'supabase',
      isAgencyOwner: true,
      agencyScopes: [],
      accessError: null,

      initialize: async () => {
        try {
          set({ isLoading: true })

          // Get current session (may fail when the backend is unreachable)
          const { data: { session }, error } = await supabase.auth.getSession()

          if (error) {
            // No verified cloud session: an unreachable or failing backend is
            // treated like "no session" so device-local access still works.
            logger.error('Error getting session:', error)
          }

          if (session) {
            // Sync user profile and get app user data
            const synced = await syncUserProfile(session, priorAccessOf(get()))

            if (synced) {
              set({
                user: synced.user,
                isAgencyOwner: synced.access.isAgencyOwner,
                agencyScopes: synced.access.agencyScopes,
                accessError: synced.accessError,
                session,
                isAuthenticated: true,
                isLoading: false
              })
            } else {
              set({ isLoading: false })
            }
          } else {
            // No Supabase session: resume a persisted local (offline-first)
            // session if one was established on this device.
            const { authMode, user } = get()
            if (authMode === 'local' && user) {
              set({ isAuthenticated: true, isLoading: false })
            } else {
              set({ isLoading: false, isAuthenticated: false })
            }
          }

          // Subscribe to auth state changes (only once)
          if (!authSubscription) {
            const { data: { subscription } } = supabase.auth.onAuthStateChange(
              async (event, session) => {
                logger.log('Auth state changed:', event)

                if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') {
                  if (session) {
                    const synced = await syncUserProfile(session, priorAccessOf(get()))
                    if (synced) {
                      set({
                        user: synced.user,
                        isAgencyOwner: synced.access.isAgencyOwner,
                        agencyScopes: synced.access.agencyScopes,
                        accessError: synced.accessError,
                        session,
                        authMode: 'supabase',
                        isAuthenticated: true,
                        isLoading: false
                      })
                    }
                  }
                } else if (event === 'SIGNED_OUT') {
                  const { authMode, user } = get()
                  if (authMode === 'local' && user) {
                    // A Supabase sign-out (e.g. a revoked cloud token at boot)
                    // must not evict an active device-local session.
                    set({ session: null, isLoading: false })
                  } else {
                    set({
                      user: null,
                      session: null,
                      isAgencyOwner: true,
                      agencyScopes: [],
                      accessError: null,
                      authMode: 'supabase',
                      isAuthenticated: false,
                      isLoading: false,
                      pendingPhone: null
                    })
                  }
                }
              }
            )
            authSubscription = subscription
          }
        } catch (err) {
          logger.error('Error initializing auth:', err)
          set({ isLoading: false, isAuthenticated: false })
        }
      },

      retryAccess: async () => {
        const { session } = get()
        if (!session) return
        const synced = await syncUserProfile(session, priorAccessOf(get()))
        if (synced) {
          set({
            user: synced.user,
            isAgencyOwner: synced.access.isAgencyOwner,
            agencyScopes: synced.access.agencyScopes,
            accessError: synced.accessError,
          })
        }
      },

      setUser: (user) => set({ user, isAuthenticated: true }),

      setSession: (session) => set({ session }),

      setPendingPhone: (phone) => set({ pendingPhone: phone }),

      login: (user, session) => set({
        user,
        session,
        isAgencyOwner: true,
        agencyScopes: [],
        accessError: null,
        authMode: 'supabase',
        isAuthenticated: true,
        pendingPhone: null,
        isLoading: false
      }),

      loginLocal: (profile) => set({
        user: {
          id: `local:${profile.id}`,
          email: '',
          name: profile.contact_name || profile.company_name,
          phone: profile.contact_phone,
          phone_verified: false,
          google_linked: false,
          profile_picture: null,
          role: profile.role,
          user_metadata: { company: { name: profile.company_name } },
        },
        session: null,
        isAgencyOwner: true,
        agencyScopes: [],
        accessError: null,
        authMode: 'local',
        isAuthenticated: true,
        pendingPhone: null,
        isLoading: false
      }),

      logout: async () => {
        const clear = () => set({
          user: null,
          session: null,
          isAgencyOwner: true,
          agencyScopes: [],
          accessError: null,
          authMode: 'supabase',
          isAuthenticated: false,
          isLoading: false,
          pendingPhone: null
        })
        // Device-local sessions hold no Supabase session: logout is purely local.
        if (!get().session) {
          clear()
          return
        }
        try {
          const { error } = await supabase.auth.signOut()
          if (error) throw error
        } catch (err) {
          // Offline logout must still work: supabase-js keeps its stored
          // session when the revoke call fails, so clear it here too.
          logger.error('Error signing out:', err)
          clearPersistedSupabaseSession()
        }
        clear()
      },

      updateUser: (updates) => set((state) => ({
        user: state.user ? { ...state.user, ...updates } : null
      })),

      setIsLoading: (loading) => set({ isLoading: loading })
    }),
    {
      name: 'truckopti-auth',
      partialize: (state) => ({
        user: state.user,
        session: state.session,
        authMode: state.authMode,
        isAgencyOwner: state.isAgencyOwner,
        agencyScopes: state.agencyScopes,
        // isAuthenticated intentionally excluded: hydrated as false on cold boot, set only after initialize() validates session
        pendingPhone: state.pendingPhone
      })
    }
  )
)
