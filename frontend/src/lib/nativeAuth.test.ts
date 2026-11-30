import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  isNativePlatform: vi.fn(() => false),
  browserOpen: vi.fn(async () => undefined),
  browserClose: vi.fn(async () => undefined),
  listenerRemove: vi.fn(async () => undefined),
  appAddListener: vi.fn(),
}))

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: h.isNativePlatform },
}))

vi.mock('@capacitor/browser', () => ({
  Browser: { open: h.browserOpen, close: h.browserClose },
}))

vi.mock('@capacitor/app', () => ({
  App: { addListener: h.appAddListener },
}))

import {
  NATIVE_AUTH_REDIRECT_URL,
  NativeAuthError,
  completeNativeAuthCallback,
  createNativeAuthDeps,
  isNativeApp,
  isNativeAuthCallbackUrl,
  startNativeGoogleSignIn,
  type NativeAuthDeps,
} from './nativeAuth'

function makeDeps(overrides: Partial<NativeAuthDeps> = {}) {
  let listener: ((url: string) => void) | null = null
  const removeListener = vi.fn()
  const deps: NativeAuthDeps = {
    signInWithOAuth: vi.fn(async () => 'https://supabase.example/auth/v1/authorize?provider=google'),
    exchangeCode: vi.fn(async () => ({ error: null })),
    openBrowser: vi.fn(async () => undefined),
    closeBrowser: vi.fn(async () => undefined),
    addUrlListener: vi.fn(async (fn: (url: string) => void) => {
      listener = fn
      return removeListener
    }),
    navigateHome: vi.fn(),
    ...overrides,
  }
  return {
    deps,
    removeListener,
    fire: (url: string) => listener?.(url),
  }
}

describe('nativeAuth', () => {
  beforeEach(() => {
    h.isNativePlatform.mockReturnValue(false)
  })

  it('reports native only when Capacitor says so', () => {
    expect(isNativeApp()).toBe(false)
    h.isNativePlatform.mockReturnValue(true)
    expect(isNativeApp()).toBe(true)
  })

  it('accepts only the exact app deep link for the auth callback', () => {
    expect(NATIVE_AUTH_REDIRECT_URL).toBe('in.truckopti.app://auth/callback')
    expect(isNativeAuthCallbackUrl('in.truckopti.app://auth/callback?code=abc')).toBe(true)
    expect(isNativeAuthCallbackUrl('in.truckopti.app://auth/other?code=abc')).toBe(false)
    expect(isNativeAuthCallbackUrl('https://evil.example/in.truckopti.app://auth/callback')).toBe(false)
    expect(isNativeAuthCallbackUrl('other.app://auth/callback?code=abc')).toBe(false)
    expect(isNativeAuthCallbackUrl('not a url')).toBe(false)
  })

  it('opens the OAuth URL in the browser and waits for the callback', async () => {
    const { deps, fire, removeListener } = makeDeps()
    await startNativeGoogleSignIn(deps)

    expect(deps.signInWithOAuth).toHaveBeenCalledWith('in.truckopti.app://auth/callback')
    expect(deps.openBrowser).toHaveBeenCalledWith('https://supabase.example/auth/v1/authorize?provider=google')
    expect(deps.addUrlListener).toHaveBeenCalledTimes(1)

    fire('in.truckopti.app://auth/callback?code=pkce-code')
    await vi.waitFor(() => expect(deps.navigateHome).toHaveBeenCalledTimes(1))
    expect(deps.closeBrowser).toHaveBeenCalled()
    expect(deps.exchangeCode).toHaveBeenCalledWith('pkce-code')
    expect(removeListener).toHaveBeenCalled()
  })

  it('ignores unrelated app URLs and handles the callback only once', async () => {
    const { deps, fire } = makeDeps()
    await startNativeGoogleSignIn(deps)

    fire('in.truckopti.app://other?x=1')
    fire('in.truckopti.app://auth/callback?code=first')
    fire('in.truckopti.app://auth/callback?code=second')

    await vi.waitFor(() => expect(deps.navigateHome).toHaveBeenCalledTimes(1))
    expect(deps.exchangeCode).toHaveBeenCalledTimes(1)
    expect(deps.exchangeCode).toHaveBeenCalledWith('first')
  })

  it('fails without opening the browser when Supabase returns no URL', async () => {
    const { deps } = makeDeps({ signInWithOAuth: vi.fn(async () => null) })
    await expect(startNativeGoogleSignIn(deps)).rejects.toBeInstanceOf(NativeAuthError)
    expect(deps.openBrowser).not.toHaveBeenCalled()
    expect(deps.addUrlListener).not.toHaveBeenCalled()
  })

  it('reports a provider error and does not exchange anything', async () => {
    const { deps } = makeDeps()
    await expect(
      completeNativeAuthCallback('in.truckopti.app://auth/callback?error=access_denied', deps)
    ).rejects.toThrow(/cancelled or failed/)
    expect(deps.exchangeCode).not.toHaveBeenCalled()
    expect(deps.navigateHome).not.toHaveBeenCalled()
  })

  it('rejects a callback without a code', async () => {
    const { deps } = makeDeps()
    await expect(completeNativeAuthCallback('in.truckopti.app://auth/callback', deps)).rejects.toThrow(
      /authorization code/
    )
    expect(deps.navigateHome).not.toHaveBeenCalled()
  })

  it('does not navigate home when the code exchange fails', async () => {
    const { deps } = makeDeps({ exchangeCode: vi.fn(async () => ({ error: new Error('bad code') })) })
    await expect(
      completeNativeAuthCallback('in.truckopti.app://auth/callback?code=expired', deps)
    ).rejects.toBeInstanceOf(NativeAuthError)
    expect(deps.navigateHome).not.toHaveBeenCalled()
  })

  it('still completes sign-in when closing the browser fails', async () => {
    const { deps } = makeDeps({ closeBrowser: vi.fn(() => Promise.reject(new Error('no tab'))) })
    await completeNativeAuthCallback('in.truckopti.app://auth/callback?code=ok', deps)
    expect(deps.navigateHome).toHaveBeenCalledTimes(1)
  })

  it('builds real dependencies on top of the Supabase client with skipBrowserRedirect', async () => {
    const client = {
      auth: {
        signInWithOAuth: vi.fn(async () => ({ data: { url: 'https://supabase.example/authorize' }, error: null })),
        exchangeCodeForSession: vi.fn(async () => ({ error: null })),
      },
    }
    const deps = createNativeAuthDeps(client)

    await expect(deps.signInWithOAuth(NATIVE_AUTH_REDIRECT_URL)).resolves.toBe('https://supabase.example/authorize')
    expect(client.auth.signInWithOAuth).toHaveBeenCalledWith({
      provider: 'google',
      options: { redirectTo: NATIVE_AUTH_REDIRECT_URL, skipBrowserRedirect: true },
    })

    await deps.openBrowser('https://supabase.example/authorize')
    expect(h.browserOpen).toHaveBeenCalledWith({ url: 'https://supabase.example/authorize' })
    await deps.closeBrowser()
    expect(h.browserClose).toHaveBeenCalled()

    h.appAddListener.mockResolvedValueOnce({ remove: h.listenerRemove })
    const remove = await deps.addUrlListener(() => undefined)
    expect(h.appAddListener).toHaveBeenCalledWith('appUrlOpen', expect.any(Function))
    remove()
    expect(h.listenerRemove).toHaveBeenCalled()
  })

  it('surfaces a Supabase OAuth error from the real dependencies', async () => {
    const client = {
      auth: {
        signInWithOAuth: vi.fn(async () => ({ data: { url: null }, error: new Error('provider disabled') })),
        exchangeCodeForSession: vi.fn(async () => ({ error: null })),
      },
    }
    await expect(createNativeAuthDeps(client).signInWithOAuth(NATIVE_AUTH_REDIRECT_URL)).rejects.toThrow(
      'provider disabled'
    )
  })
})
