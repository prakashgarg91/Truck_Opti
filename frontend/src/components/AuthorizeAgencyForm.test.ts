import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// BOOK-11: the customer authorises an agency by the short code the agency shares, not a raw uuid.

const h = vi.hoisted(() => ({ authorizeAgencyByCode: vi.fn() }))
vi.mock('../services/customerSupabaseApi', () => ({
    customerShipmentsApi: { authorizeAgencyByCode: h.authorizeAgencyByCode },
    normaliseAgencyCode: (raw: string) => raw.replace(/[\s-]/g, '').toUpperCase(),
}))
vi.mock('../utils/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))

import AuthorizeAgencyForm from './AuthorizeAgencyForm'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root | null = null
let container: HTMLElement | null = null

async function mount() {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(createElement(AuthorizeAgencyForm, { shipmentId: 'ship-1' }))
    })
}

async function type(value: string) {
    const input = container!.querySelector('input') as HTMLInputElement
    await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
        setter.call(input, value)
        input.dispatchEvent(new Event('input', { bubbles: true }))
    })
}

async function submit() {
    await act(async () => {
        container!.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
        for (let i = 0; i < 10; i++) await Promise.resolve()
    })
}

beforeEach(() => vi.clearAllMocks())
afterEach(async () => {
    if (root) await act(async () => root!.unmount())
    root = null
    container?.remove()
    container = null
})

describe('AuthorizeAgencyForm', () => {
    it('asks for the agency code, not an id', async () => {
        await mount()
        expect(container!.textContent).toContain('agency code')
        expect(container!.textContent).not.toContain('uuid')
    })

    it('authorises by code and names the agency', async () => {
        h.authorizeAgencyByCode.mockResolvedValue({ state: 'granted', agencyName: 'Alpha Transport Pvt Ltd' })
        await mount()
        await type('ab3d-ef7h')
        await submit()
        expect(h.authorizeAgencyByCode).toHaveBeenCalledWith('ship-1', 'ab3d-ef7h')
        expect(container!.querySelector('[role="status"]')?.textContent).toBe('Alpha Transport Pvt Ltd can now quote for this shipment.')
    })

    it('checks the code length before calling the server', async () => {
        await mount()
        await type('AB3')
        await submit()
        expect(h.authorizeAgencyByCode).not.toHaveBeenCalled()
        expect(container!.querySelector('[role="status"]')?.textContent).toBe('An agency code has 8 letters and numbers.')
    })

    it('shows the server message when the code is unknown', async () => {
        h.authorizeAgencyByCode.mockRejectedValue(new Error('No agency has this code. Check the code with the agency.'))
        await mount()
        await type('ZZZZZZZZ')
        await submit()
        expect(container!.querySelector('[role="status"]')?.textContent).toBe('No agency has this code. Check the code with the agency.')
    })
})
