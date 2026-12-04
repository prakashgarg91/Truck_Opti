import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// #70 follow-up: the consignee panel of one LR — collapsed by default, read on open, edit only for staff who
// may edit and only until delivery, and the WhatsApp control built from the LR facts with the trip purpose.

const h = vi.hoisted(() => ({
    readConsignee: vi.fn(),
    setConsignee: vi.fn(),
    getTrackingLinkToken: vi.fn(),
}))

vi.mock('../../lib/supabase', () => ({ supabase: {} }))
vi.mock('../../utils/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('../../services/agencyConsignmentsApi', () => ({
    agencyConsignmentsApi: { getTrackingLinkToken: h.getTrackingLinkToken },
    readConsignee: h.readConsignee,
    setConsignee: h.setConsignee,
    trackingLinkUrl: (token: string) => `https://app.example.test/t/${token}`,
}))

import ConsigneePanel, { type ConsigneePanelProps } from './ConsigneePanel'
import type { MessagingConsentRow } from '../../services/messagingConsentApi'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const TOKEN = 'a'.repeat(64)
const ACTIVE_TRIP_CONSENT: MessagingConsentRow = {
    id: 'consent-1',
    phone_e164: '+919820011122',
    subject_type: 'client',
    purpose: 'trip',
    consent_source: 'in_app_checkbox',
    consented_at: '2026-12-01T00:00:00Z',
    recorded_by: null,
    revoked_at: null,
    revoked_by: null,
}

function props(over: Partial<ConsigneePanelProps> = {}): ConsigneePanelProps {
    return {
        consignmentId: 'c-1',
        grNumber: 'AGY/2026-27/000001',
        status: 'created',
        version: 2,
        pickupLabel: 'Pune Depot',
        dropLabel: 'Delhi DC',
        canRead: true,
        canManage: true,
        consents: [],
        onConsentChanged: vi.fn(),
        onSaved: vi.fn(),
        ...over,
    }
}

let root: Root | null = null
let container: HTMLElement | null = null

async function mount(p: ConsigneePanelProps) {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(createElement(ConsigneePanel, p))
    })
}

async function flush() {
    await act(async () => {
        await new Promise((r) => setTimeout(r, 0))
    })
}

const text = () => container!.textContent || ''
const toggle = () => container!.querySelector('[data-testid="consignee-toggle-c-1"]') as HTMLButtonElement
const button = (name: string) =>
    Array.from(container!.querySelectorAll('button')).find((b) => (b.textContent || '').trim() === name) as HTMLButtonElement | undefined
const phoneInput = () => container!.querySelector('input[type="tel"]') as HTMLInputElement | null

async function click(el: HTMLElement | null | undefined) {
    expect(el).toBeTruthy()
    await act(async () => {
        el!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        await new Promise((r) => setTimeout(r, 0))
    })
}

async function type(el: HTMLInputElement | null, value: string) {
    expect(el).toBeTruthy()
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(el, value)
        el!.dispatchEvent(new Event('input', { bubbles: true }))
    })
}

beforeEach(() => {
    h.readConsignee.mockReset()
    h.setConsignee.mockReset()
    h.getTrackingLinkToken.mockReset()
    h.readConsignee.mockResolvedValue({ ok: true, name: 'Ravi Traders', phone: '+919820011122' })
    h.getTrackingLinkToken.mockResolvedValue({ ok: true, token: TOKEN })
})

afterEach(() => {
    act(() => root?.unmount())
    container?.remove()
    root = null
    container = null
})

describe('ConsigneePanel', () => {
    it('is collapsed by default and reads nothing until it is opened', async () => {
        await mount(props())
        expect(text()).toContain('Consignee and WhatsApp')
        expect(h.readConsignee).not.toHaveBeenCalled()
        expect(h.getTrackingLinkToken).not.toHaveBeenCalled()
    })

    it('opens for dispatchers: shows the saved consignee, the edit form and the tracking link lookup', async () => {
        await mount(props())
        await click(toggle())
        await flush()
        expect(h.readConsignee).toHaveBeenCalledWith('c-1')
        expect(h.getTrackingLinkToken).toHaveBeenCalledWith('c-1')
        expect(text()).toContain('Ravi Traders')
        expect(text()).toContain('+91 98200 11122')
        expect(button('Save consignee')).toBeTruthy()
    })

    it('refuses an invalid phone before any save is sent', async () => {
        await mount(props())
        await click(toggle())
        await flush()
        await type(phoneInput(), '12345')
        await click(button('Save consignee'))
        await flush()
        expect(h.setConsignee).not.toHaveBeenCalled()
        expect(text()).toContain('Enter a valid Indian mobile number')
    })

    it('saves a normalised phone at the version it read, then tells the page to reload', async () => {
        const p = props()
        h.setConsignee.mockResolvedValue({ ok: true, version: 3 })
        await mount(p)
        await click(toggle())
        await flush()
        await type(phoneInput(), '98200 11199')
        await click(button('Save consignee'))
        await flush()
        expect(h.setConsignee).toHaveBeenCalledWith({
            consignmentId: 'c-1',
            name: 'Ravi Traders',
            phone: '+919820011199',
            expectedVersion: 2,
        })
        expect(p.onSaved).toHaveBeenCalled()
    })

    it('shows the server message when the save is refused (stale version)', async () => {
        h.setConsignee.mockResolvedValue({ ok: false, error: 'version_conflict', message: 'The LR changed. Reload and try again.', currentVersion: 5 })
        await mount(props())
        await click(toggle())
        await flush()
        await click(button('Save consignee'))
        await flush()
        expect(text()).toContain('The LR changed. Reload and try again.')
    })

    it('shows no edit form once the goods are delivered, and says why', async () => {
        await mount(props({ status: 'delivered' }))
        await click(toggle())
        await flush()
        expect(button('Save consignee')).toBeUndefined()
        expect(text()).toContain('locked now that the goods are delivered')
    })

    it('shows the details but no edit form to finance, and does not fetch the tracking link', async () => {
        await mount(props({ canManage: false }))
        await click(toggle())
        await flush()
        expect(text()).toContain('Ravi Traders')
        expect(button('Save consignee')).toBeUndefined()
        expect(h.getTrackingLinkToken).not.toHaveBeenCalled()
    })

    it('reads nothing for a viewer, who is shown that the details are not available to their role', async () => {
        await mount(props({ canRead: false, canManage: false }))
        await click(toggle())
        await flush()
        expect(h.readConsignee).not.toHaveBeenCalled()
        expect(text()).toContain('not shown for your staff role')
    })

    it('builds the WhatsApp link from the LR facts with the client trip purpose, and carries no phone digits in the text', async () => {
        await mount(props({ consents: [ACTIVE_TRIP_CONSENT] }))
        await click(toggle())
        await flush()
        const link = container!.querySelector('a[href^="https://wa.me/919820011122"]') as HTMLAnchorElement | null
        expect(link).toBeTruthy()
        const message = decodeURIComponent(link!.getAttribute('href')!.split('?text=')[1])
        expect(message).toContain('GR AGY/2026-27/000001')
        expect(message).toContain('Pune Depot to Delhi DC')
        expect(message).toContain('Status: Booked')
        expect(message).toContain(`Track it here: https://app.example.test/t/${TOKEN}`)
        expect(message).not.toContain('98200')
        expect(message).not.toContain('Ravi')
    })

    it('keeps the WhatsApp action disabled until a trip consent is on file for this number', async () => {
        await mount(props({ consents: [] }))
        await click(toggle())
        await flush()
        expect(container!.querySelector('a[href^="https://wa.me/"]')).toBeNull()
        expect(text()).toContain('Record consent first')
    })
})
