import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it } from 'vitest'

import AuthLayout from './AuthLayout'

// Launch a11y audit item 4: auth pages share AuthLayout, which owns the single <main> landmark
// and the skip link. The skip link must be the first focusable element and point at the main.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

let root: Root | null = null
let container: HTMLElement | null = null

async function mountAuthCard(): Promise<HTMLElement> {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(
            createElement(
                MemoryRouter,
                { initialEntries: ['/login'] },
                createElement(
                    Routes,
                    null,
                    createElement(
                        Route,
                        { element: createElement(AuthLayout) },
                        createElement(Route, { path: '/login', element: createElement('button', { type: 'button' }, 'Sign in') }),
                    ),
                ),
            ),
        )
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
})

describe('AuthLayout landmarks and skip link', () => {
    it('has exactly one main landmark, with the skip target id', async () => {
        const scope = await mountAuthCard()
        const mains = scope.querySelectorAll('main')
        expect(mains.length).toBe(1)
        expect(mains[0].id).toBe('main-content')
        expect(mains[0].getAttribute('tabindex')).toBe('-1')
    })

    it('makes the skip link the first focusable element and targets the main', async () => {
        const scope = await mountAuthCard()
        const first = scope.querySelector(FOCUSABLE) as HTMLAnchorElement | null
        expect(first).not.toBeNull()
        expect(first!.getAttribute('href')).toBe('#main-content')
        expect(first!.textContent).toBe('Skip to main content')
        expect(first!.className).toContain('sr-only')
        expect(first!.className).toContain('focus:not-sr-only')
        expect(scope.querySelector('#main-content')).toBe(scope.querySelector('main'))
    })

    it('keeps the page heading inside the document outline', async () => {
        const scope = await mountAuthCard()
        const headings = Array.from(scope.querySelectorAll('h1,h2,h3,h4,h5,h6')).map((h) => h.tagName)
        expect(headings).toEqual(['H1'])
    })
})
