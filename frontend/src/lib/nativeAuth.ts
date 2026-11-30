import { App, type URLOpenListenerEvent } from '@capacitor/app'
import { Browser } from '@capacitor/browser'
import { Capacitor } from '@capacitor/core'

// Native-only Google sign-in. Google blocks OAuth inside embedded WebViews, so
// on the Android app the Supabase OAuth URL is opened in a Chrome Custom Tab
// and the PKCE code comes back through the in.truckopti.app://auth/callback
// deep link. Web sign-in never reaches this module (see supabaseApi).

export const NATIVE_APP_SCHEME = 'in.truckopti.app'
export const NATIVE_AUTH_REDIRECT_URL = `${NATIVE_APP_SCHEME}://auth/callback`

export function isNativeApp(): boolean {
  return Capacitor.isNativePlatform()
}

/** True only for the exact app deep link the Supabase redirect allow-list must contain. */
export function isNativeAuthCallbackUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === `${NATIVE_APP_SCHEME}:` && parsed.host === 'auth' && parsed.pathname === '/callback'
  } catch {
    return false
  }
}

/** The subset of Supabase auth and Capacitor plugins the native flow needs; injectable for tests. */
export interface NativeAuthDeps {
  /** Returns the Supabase Google OAuth URL without redirecting the page. */
  signInWithOAuth(redirectTo: string): Promise<string | null>
  /** Exchanges the PKCE authorization code for a session. */
  exchangeCode(code: string): Promise<{ error: unknown }>
  openBrowser(url: string): Promise<void>
  closeBrowser(): Promise<void>
  /** Registers a listener for incoming app URLs and returns an unsubscribe function. */
  addUrlListener(listener: (url: string) => void): Promise<() => void>
  navigateHome(): void
}

export class NativeAuthError extends Error {}

/**
 * Completes the OAuth round trip for a deep link: closes the Custom Tab,
 * exchanges the code and returns to the home page. Throws NativeAuthError on
 * a provider error or a missing/failed code exchange.
 */
export async function completeNativeAuthCallback(url: string, deps: NativeAuthDeps): Promise<void> {
  await deps.closeBrowser().catch(() => undefined)
  const parsed = new URL(url)
  const providerError = parsed.searchParams.get('error_description') ?? parsed.searchParams.get('error')
  if (providerError) {
    throw new NativeAuthError('Google sign-in was cancelled or failed. Please try again.')
  }
  const code = parsed.searchParams.get('code')
  if (!code) {
    throw new NativeAuthError('Google sign-in did not return an authorization code. Please try again.')
  }
  const { error } = await deps.exchangeCode(code)
  if (error) {
    throw new NativeAuthError('Could not complete Google sign-in. Please try again.')
  }
  deps.navigateHome()
}

/**
 * Starts Google sign-in in the Custom Tab. The deep-link listener is attached
 * before the browser opens so the callback cannot be missed.
 */
export async function startNativeGoogleSignIn(
  deps: NativeAuthDeps,
  onError: (error: unknown) => void = () => undefined
): Promise<void> {
  const url = await deps.signInWithOAuth(NATIVE_AUTH_REDIRECT_URL)
  if (!url) {
    throw new NativeAuthError('Google sign-in did not return a sign-in URL. Please try again.')
  }
  let unsubscribe: (() => void) | null = null
  let handled = false
  unsubscribe = await deps.addUrlListener((incoming) => {
    if (handled || !isNativeAuthCallbackUrl(incoming)) return
    handled = true
    unsubscribe?.()
    completeNativeAuthCallback(incoming, deps).catch(onError)
  })
  await deps.openBrowser(url)
}

/** Real dependencies for the Android app, built around the shared Supabase client. */
export function createNativeAuthDeps(client: {
  auth: {
    signInWithOAuth: (credentials: {
      provider: 'google'
      options: { redirectTo: string; skipBrowserRedirect: boolean }
    }) => Promise<{ data: { url?: string | null }; error: unknown }>
    exchangeCodeForSession: (code: string) => Promise<{ error: unknown }>
  }
}): NativeAuthDeps {
  return {
    async signInWithOAuth(redirectTo) {
      const { data, error } = await client.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo, skipBrowserRedirect: true },
      })
      if (error) throw error
      return data.url ?? null
    },
    exchangeCode: (code) => client.auth.exchangeCodeForSession(code),
    openBrowser: (url) => Browser.open({ url }),
    closeBrowser: () => Browser.close(),
    async addUrlListener(listener) {
      const handle = await App.addListener('appUrlOpen', (event: URLOpenListenerEvent) => listener(event.url))
      return () => {
        void handle.remove()
      }
    },
    navigateHome: () => {
      window.location.assign('/')
    },
  }
}
