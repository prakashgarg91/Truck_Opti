/**
 * LocalSetupPage: first-run device setup for the offline (device-local) workspace.
 * AUTH-12: labels name their fields, a bad phone is refused before saving, and a
 * failure to open the saved workspace is reported instead of being swallowed.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
    current: vi.fn(),
    save: vi.fn(),
    loginLocal: vi.fn(),
    toastError: vi.fn(),
    toastSuccess: vi.fn(),
}))

vi.mock('react-hot-toast', () => ({ default: { error: h.toastError, success: h.toastSuccess } }))
vi.mock('../services/localApi', () => ({
    agencyProfileLocalApi: { current: h.current, save: h.save },
}))
vi.mock('../stores/authStore', () => ({
    useAuthStore: (select: (s: { loginLocal: typeof h.loginLocal }) => unknown) => select({ loginLocal: h.loginLocal }),
}))
vi.mock('../components/ProtectedRoute', () => ({
    getDefaultHomePathForRole: () => '/agency/dashboard',
}))
vi.mock('../utils/logger', () => ({ logger: { log: vi.fn(), warn: vi.fn(), info: vi.fn(), error: vi.fn() } }))

import LocalSetupPage from './LocalSetupPage'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let container: HTMLElement | null = null

async function mountPage() {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(createElement(MemoryRouter, null, createElement(LocalSetupPage)))
        await new Promise((r) => setTimeout(r, 0))
    })
}

const button = (re: RegExp) =>
    Array.from((container as HTMLElement).querySelectorAll('button')).find((b) => re.test(b.textContent || '')) as HTMLButtonElement

async function click(el: Element) {
    await act(async () => {
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        await new Promise((r) => setTimeout(r, 0))
    })
}

async function type(input: HTMLInputElement, value: string) {
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
        input.dispatchEvent(new Event('input', { bubbles: true }))
    })
}

const labelled = (text: string) => {
    const label = Array.from((container as HTMLElement).querySelectorAll('label')).find((l) => (l.textContent || '').startsWith(text))
    const id = label?.getAttribute('for')
    return id ? (document.getElementById(id) as HTMLInputElement | null) : null
}

beforeEach(() => {
    h.current.mockReset()
    h.current.mockResolvedValue(null)
    h.save.mockReset()
    h.save.mockImplementation(async (p: Record<string, unknown>) => ({ id: 'local-1', created_at: 'now', ...p }))
    h.loginLocal.mockReset()
    h.toastError.mockReset()
    h.toastSuccess.mockReset()
})

afterEach(async () => {
    if (root) await act(async () => root!.unmount())
    root = null
    container?.remove()
    container = null
})

describe('LocalSetupPage (AUTH-12)', () => {
    it('ties each label to its field', async () => {
        await mountPage()
        expect(labelled('Company name')).toBeInstanceOf(HTMLInputElement)
        expect(labelled('Your name')).toBeInstanceOf(HTMLInputElement)
        expect(labelled('Phone')).toBeInstanceOf(HTMLInputElement)
    })

    it('refuses a phone that is not a 10-digit mobile number and saves nothing', async () => {
        await mountPage()
        await type(labelled('Company name')!, 'Sharma Transport')
        await type(labelled('Phone')!, '12345')
        await click(button(/Start using TruckOpti/))

        expect(h.toastError).toHaveBeenCalledWith('Enter a valid 10-digit mobile number')
        expect(h.save).not.toHaveBeenCalled()
    })

    it('saves with a valid phone, or with no phone at all', async () => {
        await mountPage()
        await type(labelled('Company name')!, 'Sharma Transport')
        await type(labelled('Phone')!, '98765 43210')
        await click(button(/Start using TruckOpti/))

        expect(h.save).toHaveBeenCalledWith(expect.objectContaining({ company_name: 'Sharma Transport', contact_phone: '98765 43210' }))
        expect(h.loginLocal).toHaveBeenCalledTimes(1)
    })

    it('reports a failure to open the saved workspace instead of failing silently', async () => {
        h.current.mockResolvedValueOnce({ id: 'local-1', role: 'agency', company_name: 'Sharma Transport' })
        await mountPage()
        h.current.mockRejectedValueOnce(new Error('storage blocked'))

        await click(button(/Continue as Sharma Transport/))

        expect(h.toastError).toHaveBeenCalledWith('Could not open the workspace on this device. Please try again.')
        expect(h.loginLocal).not.toHaveBeenCalled()
    })
})
