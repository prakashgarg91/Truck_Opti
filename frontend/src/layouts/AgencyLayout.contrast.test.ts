import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from '../stores/authStore'

vi.mock('../lib/supabase', () => ({
  supabase: { auth: { signOut: vi.fn() }, from: vi.fn(), channel: vi.fn(), removeChannel: vi.fn() },
  isSupabaseConfigured: false,
}))
vi.mock('../components/billing/useEntitlement', () => ({
  useEntitlement: () => ({ entitlement: undefined, view: null, isLoading: false, isError: false, refetch: vi.fn() }),
}))
vi.mock('../components/billing/AgencyBillingBanner', () => ({ default: () => null }))

import AgencyLayout from './AgencyLayout'
import ProtectedRoute from '../components/ProtectedRoute'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// Light grey labels in the agency shell must pass WCAG AA (4.5:1) on white and slate-50.
// slate-400 (#94a3b8) on white is about 2.6:1, so the light variant is slate-500 (about 4.8:1).

let container: HTMLDivElement
let root: Root

function setAuth() {
  useAuthStore.setState({
    user: { id: 'u1', email: 'a@b.c', name: 'N', phone: null, phone_verified: false, google_linked: false, profile_picture: null, role: 'agency' },
    isAuthenticated: true,
    isLoading: false,
    isAgencyOwner: true,
    agencyScopes: [],
  })
}

async function renderAt(path: string) {
  const page = (text: string) => createElement('div', null, text)
  await act(async () => {
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: [path] },
        createElement(
          Routes,
          null,
          createElement(
            Route,
            { element: createElement(ProtectedRoute, { allowedRoles: ['agency'], children: createElement(AgencyLayout) }) },
            createElement(Route, { path: '/agency/fleet', element: page('FLEET PAGE') }),
          ),
        ),
      ),
    )
  })
}

const labelled = (tag: string, label: string) =>
  Array.from(container.querySelectorAll<HTMLElement>(tag)).find((el) => (el.textContent ?? '').trim() === label)

describe('AgencyLayout label contrast', () => {
  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('no light-only slate-400 text remains in the shell (sidebar, header, bottom nav, More sheet)', async () => {
    setAuth()
    await renderAt('/agency/fleet')
    expect(container.querySelectorAll('.text-slate-400').length).toBe(0)
  })

  it('the sidebar MENU label and the signed-in email use slate-500 in light mode and slate-400 in dark mode', async () => {
    setAuth()
    await renderAt('/agency/fleet')
    for (const el of [labelled('p', 'Menu'), labelled('p', 'a@b.c')]) {
      expect(el).toBeDefined()
      expect(el!.classList.contains('text-slate-500')).toBe(true)
      expect(el!.classList.contains('dark:text-slate-400')).toBe(true)
    }
  })

  it('mobile bottom-nav labels use slate-500 (dark: slate-400) whenever the tab is inactive', async () => {
    setAuth()
    await renderAt('/agency/fleet')
    const bottomNav = container.querySelector('nav[aria-label="Agency main"]')!
    const tabs = Array.from(bottomNav.querySelectorAll<HTMLElement>('a, button'))
    expect(tabs.length).toBeGreaterThan(0)
    const inactive = tabs.filter((t) => !t.className.includes('text-indigo-600'))
    expect(inactive.length).toBeGreaterThan(0)
    for (const tab of inactive) {
      expect(tab.classList.contains('text-slate-500')).toBe(true)
      expect(tab.className).toContain('dark:text-slate-400')
    }
  })

  it('bottom nav uses the defined safe-area class so tabs clear the home indicator', async () => {
    setAuth()
    await renderAt('/agency/fleet')
    const bottomNav = container.querySelector('nav[aria-label="Agency main"]')!
    expect(bottomNav.classList.contains('safe-area-inset-bottom')).toBe(true)
    expect(bottomNav.classList.contains('safe-area-bottom')).toBe(false)
  })
})
