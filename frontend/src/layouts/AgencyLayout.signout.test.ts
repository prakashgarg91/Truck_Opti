import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from '../stores/authStore'

// AUTH-5: the agency shell signs out through the app's own logout, which also ends an
// offline or device-local session. A bare supabase.auth.signOut() returns {error} offline
// (it does not throw) and is ignored by SIGNED_OUT in local mode, so "Signed out" was shown
// while the session stayed.

const h = vi.hoisted(() => ({ signOut: vi.fn(), toastSuccess: vi.fn(), toastError: vi.fn() }))

vi.mock('react-hot-toast', () => ({ default: { success: h.toastSuccess, error: h.toastError } }))
vi.mock('../lib/supabase', () => ({
  supabase: { auth: { signOut: h.signOut }, from: vi.fn(), channel: vi.fn(), removeChannel: vi.fn() },
  isSupabaseConfigured: false,
}))
vi.mock('../components/billing/useEntitlement', () => ({
  useEntitlement: () => ({ entitlement: undefined, view: null, isLoading: false, isError: false, refetch: vi.fn() }),
}))
vi.mock('../components/billing/AgencyBillingBanner', () => ({ default: () => null }))

import AgencyLayout from './AgencyLayout'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

async function render() {
  await act(async () => {
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: ['/agency/fleet'] },
        createElement(
          Routes,
          null,
          createElement(Route, { element: createElement(AgencyLayout) }, createElement(Route, { path: '/agency/fleet', element: createElement('div', null, 'FLEET') })),
          createElement(Route, { path: '/login', element: createElement('div', { 'data-testid': 'login' }, 'LOGIN') }),
        ),
      ),
    )
  })
}

async function clickSignOut() {
  const button = Array.from(container.querySelectorAll('button')).find((b) => /sign out/i.test(b.textContent ?? '') || /sign out/i.test(b.getAttribute('aria-label') ?? ''))
  expect(button).toBeTruthy()
  await act(async () => {
    button!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    await new Promise((r) => setTimeout(r, 0))
  })
}

describe('AgencyLayout sign out', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it('a device-local agency owner is really signed out (no Supabase session to revoke)', async () => {
    useAuthStore.getState().loginLocal({ id: 'p-1', role: 'agency', company_name: 'Local Co', contact_name: 'Ravi', contact_phone: null } as never)
    await render()
    await clickSignOut()
    expect(useAuthStore.getState().isAuthenticated).toBe(false)
    expect(useAuthStore.getState().user).toBeNull()
    expect(container.querySelector('[data-testid="login"]')).not.toBeNull()
    expect(h.toastSuccess).toHaveBeenCalledWith('Signed out')
  })

  it('offline: a cloud sign-out whose revoke fails still ends the session before saying Signed out', async () => {
    h.signOut.mockResolvedValue({ error: new Error('Failed to fetch') })
    window.localStorage.setItem('sb-proj-auth-token', '{"access_token":"x"}')
    useAuthStore.setState({
      user: { id: 'u1', email: 'a@b.c', name: 'N', phone: null, phone_verified: false, google_linked: false, profile_picture: null, role: 'agency' },
      session: { access_token: 'x' } as never,
      authMode: 'supabase',
      isAuthenticated: true,
      isLoading: false,
      isAgencyOwner: true,
      agencyScopes: [],
    })
    await render()
    await clickSignOut()
    expect(h.signOut).toHaveBeenCalledTimes(1)
    expect(useAuthStore.getState().isAuthenticated).toBe(false)
    expect(useAuthStore.getState().session).toBeNull()
    expect(window.localStorage.getItem('sb-proj-auth-token')).toBeNull()
    expect(h.toastSuccess).toHaveBeenCalledWith('Signed out')
  })

  it('when logout itself fails, the user stays and is not told Signed out', async () => {
    useAuthStore.setState({
      user: { id: 'u1', email: 'a@b.c', name: 'N', phone: null, phone_verified: false, google_linked: false, profile_picture: null, role: 'agency' },
      isAuthenticated: true,
      isLoading: false,
      logout: vi.fn(async () => { throw new Error('boom') }),
    })
    await render()
    await clickSignOut()
    expect(h.toastSuccess).not.toHaveBeenCalledWith('Signed out')
    expect(h.toastError).toHaveBeenCalled()
    expect(container.querySelector('[data-testid="login"]')).toBeNull()
  })
})
