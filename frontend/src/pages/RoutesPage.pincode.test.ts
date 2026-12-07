import { act } from 'react'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Routes page with a slow PIN code table: a route generated before the table arrives still waits
// for it, so the preview never uses city names alone for PIN code stops.

const h = vi.hoisted(() => ({
    getAll: vi.fn(),
    create: vi.fn(),
    checkLimit: vi.fn(),
    showUpgradePrompt: vi.fn(),
    toastError: vi.fn(),
}))

vi.mock('react-hot-toast', () => ({ default: { error: h.toastError, success: vi.fn() } }))
vi.mock('../utils/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('../stores/languageStore', () => ({ useLanguageStore: () => ({ language: 'en' }) }))
vi.mock('../stores/authStore', () => ({ useAuthStore: () => ({ user: { id: 'user-1' } }) }))
vi.mock('../hooks/useSubscription', () => ({
    useSubscription: () => ({ checkLimit: h.checkLimit, showUpgradePrompt: h.showUpgradePrompt }),
}))
vi.mock('../components/MapViewWrapper', () => ({ default: () => null }))
vi.mock('../services/supabaseApi', () => ({
    routesSupabaseApi: { getAll: h.getAll, create: h.create },
}))

const slow = vi.hoisted(() => ({ release: null as null | (() => void), calls: 0 }))

vi.mock('../lib/routeOptimizer/pincodes', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/routeOptimizer/pincodes')>()
    const table = actual.parsePincodeTable({
        credit: 'PIN code locations: test table',
        data: [110001, 28637, 77218, 110020, 28535, 77278, 110085, 28720, 77103],
    })
    let pending: Promise<typeof table> | null = null
    return {
        ...actual,
        loadPincodeTable: () => {
            slow.calls++
            if (!pending) {
                pending = new Promise((resolve) => {
                    slow.release = () => resolve(table)
                })
            }
            return pending
        },
    }
})

import { MemoryRouter } from 'react-router-dom'
import RoutesPage from './RoutesPage'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root | null = null
let container: HTMLElement | null = null

async function flush() {
    await act(async () => {
        await new Promise((r) => setTimeout(r, 0))
    })
}

async function mountPage(): Promise<HTMLElement> {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(createElement(MemoryRouter, null, createElement(RoutesPage)))
        await new Promise((r) => setTimeout(r, 0))
    })
    await flush()
    return container
}

beforeEach(() => {
    vi.clearAllMocks()
    h.getAll.mockResolvedValue([])
    h.create.mockResolvedValue({ id: 'new-route' })
    h.checkLimit.mockResolvedValue(true)
})

afterEach(async () => {
    if (root) {
        await act(async () => root!.unmount())
        root = null
    }
    container?.remove()
    container = null
})

const text = () => (container as HTMLElement).textContent || ''
const button = (re: RegExp) =>
    Array.from((container as HTMLElement).querySelectorAll('button')).find((b) => re.test(b.textContent || '')) as
        | HTMLButtonElement
        | undefined
const inputByPlaceholder = (placeholder: string) =>
    (container as HTMLElement).querySelector(`input[placeholder="${placeholder}"]`) as HTMLInputElement | null

async function setValue(input: HTMLInputElement | null, value: string) {
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
        input?.dispatchEvent(new Event('input', { bubbles: true }))
        await new Promise((r) => setTimeout(r, 0))
    })
}

async function click(b: HTMLButtonElement | undefined) {
    await act(async () => {
        b?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        await new Promise((r) => setTimeout(r, 0))
    })
    await flush()
}

async function openModalWith(start: string, destinations: string[]) {
    await click(button(/New Route/))
    await setValue(inputByPlaceholder('City or PIN code, e.g. Okhla 110020'), start)
    await setValue(inputByPlaceholder('Destination 1'), destinations[0])
    for (let i = 1; i < destinations.length; i++) {
        await click(button(/Add Another Stop/))
        await setValue(inputByPlaceholder(`Destination ${i + 1}`), destinations[i])
    }
}


describe('RoutesPage with a slow PIN code table', () => {
    it('waits for the table before building the preview', async () => {
        await mountPage()
        await openModalWith('GPO 110001', ['Rohini 110085', 'Okhla 110020'])
        expect(text()).not.toContain('PIN code locations: test table')

        await click(button(/Generate Best Route/))
        expect(text()).not.toContain('Optimised order')
        expect(text()).not.toContain('Starting point not recognised')

        await act(async () => {
            slow.release?.()
            await new Promise((r) => setTimeout(r, 0))
        })
        await flush()
        expect(text()).toContain('Optimised order')
        expect(text()).not.toContain('Could not locate')
        expect(text()).toContain('PIN code locations: test table')
    })
})
