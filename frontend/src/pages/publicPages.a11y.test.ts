import { act } from 'react'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// WCAG structure for the public pages (launch a11y audit, items 4, 2 and 6):
// exactly one <main id="main-content">, a visually hidden "Skip to main content" link as the
// first focusable element, a heading sequence that never skips a level, and an underlined
// text link in the Terms prose.

vi.mock('../hooks/useSellerGstRegistered', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../hooks/useSellerGstRegistered')>()),
    useSellerGstRegistered: () => ({ status: 'ready', registered: true }),
}))
vi.mock('../services/subscriptionApi', () => ({
    subscriptionPlansApi: { getAll: vi.fn(async () => []) },
}))
vi.mock('../stores/authStore', () => ({
    useAuthStore: () => ({ user: null }),
}))
vi.mock('../hooks/useSubscription', () => ({
    useSubscription: () => ({ subscription: null, plan: null }),
}))

import LandingPage from './LandingPage'
import PricingPage from './PricingPage'
import TermsPage from './TermsPage'
import PrivacyPage from './PrivacyPage'
import ContactPage from './ContactPage'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

let root: Root | null = null
let container: HTMLElement | null = null

async function mountAt(path: string, page: () => ReturnType<typeof createElement>): Promise<HTMLElement> {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(
            createElement(
                QueryClientProvider,
                { client },
                createElement(MemoryRouter, { initialEntries: [path] }, page()),
            ),
        )
        await new Promise((r) => setTimeout(r, 50))
    })
    return container
}

afterEach(async () => {
    if (root) {
        await act(async () => root!.unmount())
        root = null
    }
    container?.remove()
    container = null
    document.title = ''
})

beforeEach(() => {
    document.title = ''
})

const PAGES: Array<[string, string, () => ReturnType<typeof createElement>]> = [
    ['/', 'LandingPage', () => createElement(LandingPage)],
    ['/pricing', 'PricingPage', () => createElement(PricingPage)],
    ['/terms', 'TermsPage', () => createElement(TermsPage)],
    ['/privacy', 'PrivacyPage', () => createElement(PrivacyPage)],
    ['/contact', 'ContactPage', () => createElement(ContactPage)],
]

function headingLevels(scope: HTMLElement): number[] {
    return Array.from(scope.querySelectorAll('h1,h2,h3,h4,h5,h6')).map((h) => Number(h.tagName.charAt(1)))
}

describe.each(PAGES)('%s public page structure (%s)', (path, _name, page) => {
    it('renders exactly one main landmark with the skip target id', async () => {
        const scope = await mountAt(path, page)
        const mains = scope.querySelectorAll('main')
        expect(mains.length).toBe(1)
        expect(mains[0].id).toBe('main-content')
    })

    it('puts the skip link first in tab order and it targets the main landmark', async () => {
        const scope = await mountAt(path, page)
        const firstFocusable = scope.querySelector(FOCUSABLE) as HTMLAnchorElement | null
        expect(firstFocusable).not.toBeNull()
        expect(firstFocusable!.tagName).toBe('A')
        expect(firstFocusable!.getAttribute('href')).toBe('#main-content')
        expect(firstFocusable!.textContent).toBe('Skip to main content')
        expect(firstFocusable!.className).toContain('sr-only')
        expect(firstFocusable!.className).toContain('focus:not-sr-only')
        expect(scope.querySelectorAll('a[href="#main-content"]').length).toBe(1)
    })

    it('never skips a heading level', async () => {
        const scope = await mountAt(path, page)
        const levels = headingLevels(scope)
        expect(levels.length).toBeGreaterThan(0)
        let previous = 0
        for (const level of levels) {
            if (previous > 0) expect(level).toBeLessThanOrEqual(previous + 1)
            previous = level
        }
    })
})

describe('TermsPage link styling', () => {
    it('underlines the Privacy Policy link by default, not only on hover', async () => {
        const scope = await mountAt('/terms', () => createElement(TermsPage))
        const link = scope.querySelector('a[href="/privacy"]') as HTMLAnchorElement | null
        expect(link).not.toBeNull()
        expect(link!.textContent).toBe('Privacy Policy')
        const classes = link!.className.split(/\s+/)
        expect(classes).toContain('underline')
        expect(classes).not.toContain('hover:underline')
    })
})
