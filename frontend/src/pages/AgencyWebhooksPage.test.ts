import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// #70 webhooks page: states, create with the one-time secret, client-side URL check, confirmed
// pause/resume/revoke/rotate, send test, edit, recent deliveries and the plan gate.

const h = vi.hoisted(() => ({
    listEndpoints: vi.fn(),
    listDeliveries: vi.fn(),
    createEndpoint: vi.fn(),
    updateEndpoint: vi.fn(),
    setStatus: vi.fn(),
    rotateSecret: vi.fn(),
    sendTest: vi.fn(),
    toastError: vi.fn(),
    toastSuccess: vi.fn(),
    logError: vi.fn(),
}))

vi.mock('react-hot-toast', () => ({ default: { error: h.toastError, success: h.toastSuccess } }))
vi.mock('../utils/logger', () => ({ logger: { error: h.logError, warn: vi.fn(), info: vi.fn() } }))
vi.mock('../services/agencyWebhooksApi', () => ({
    agencyWebhooksApi: {
        listEndpoints: h.listEndpoints,
        listDeliveries: h.listDeliveries,
        createEndpoint: h.createEndpoint,
        updateEndpoint: h.updateEndpoint,
        setStatus: h.setStatus,
        rotateSecret: h.rotateSecret,
        sendTest: h.sendTest,
    },
}))

import AgencyWebhooksPage from './AgencyWebhooksPage'
import { UserFacingError } from '../utils/userFacingError'
import { withGate, gateFor, sbError, SB004_ERROR } from '../components/billing/testGate'
import type { BillingGate } from '../components/billing/BillingGate'
import { WEBHOOK_EVENT_TYPES } from '../lib/webhooks'

const SECRET = 'whsec_' + '0123456789abcdef'.repeat(4)

const ep = (id: string, name: string, status = 'active', extra: Record<string, unknown> = {}) => ({
    id, name, url: `https://hooks.example.com/${id}`, events: [...WEBHOOK_EVENT_TYPES], status, paused_reason: status === 'paused' ? 'manual' : null,
    secret_hint: 'cdef', failure_streak: 0, version: 2, created_at: '2026-12-01T00:00:00Z', ...extra,
})

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root | null = null
let container: HTMLElement | null = null

async function mountPage(gate?: BillingGate): Promise<HTMLElement> {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        const page = createElement(MemoryRouter, null, createElement(AgencyWebhooksPage))
        root!.render(gate ? withGate(page, gate) : page)
        await new Promise((r) => setTimeout(r, 0))
    })
    return container
}

beforeEach(() => {
    vi.clearAllMocks()
    h.listEndpoints.mockResolvedValue([])
    h.listDeliveries.mockResolvedValue([])
})

afterEach(async () => {
    if (root) {
        await act(async () => root!.unmount())
        root = null
    }
    container?.remove()
    container = null
})

const q = (sel: string) => (container as HTMLElement).querySelector(sel)
const text = () => (container as HTMLElement).textContent || ''
const button = (re: RegExp) =>
    Array.from((container as HTMLElement).querySelectorAll('button')).find(
        (b) => re.test(b.textContent || '') || re.test(b.getAttribute('aria-label') || '')
    ) as HTMLButtonElement | undefined

async function click(el: HTMLElement) {
    await act(async () => {
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        await new Promise((r) => setTimeout(r, 0))
    })
}

async function setValue(el: HTMLInputElement, value: string) {
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(el, value)
        el.dispatchEvent(new Event('input', { bubbles: true }))
    })
}

async function fillAndSubmit(url = 'https://hooks.acme.com/truckopti', name = 'Acme SAP') {
    await setValue(q('#webhooks-name') as HTMLInputElement, name)
    await setValue(q('#webhooks-url') as HTMLInputElement, url)
    await click(button(/^Add endpoint/)!)
}

describe('AgencyWebhooksPage', () => {
    it('shows a busy loading state, then the empty list and the receiver guide', async () => {
        h.listEndpoints.mockReturnValueOnce(new Promise(() => {}))
        await mountPage()
        expect(q('[data-testid="webhooks-loading"]')?.getAttribute('aria-busy')).toBe('true')
        await act(async () => root!.unmount())
        root = null
        container?.remove()
        await mountPage()
        expect(q('[data-testid="webhooks-empty"]')).not.toBeNull()
        expect(q('[data-testid="webhooks-verify"]')?.textContent).toContain('timingSafeEqual')
        expect(q('a[href="/agency/erp"]')).not.toBeNull()
    })

    it('shows the denied state for a scope refusal and an error with Retry otherwise', async () => {
        h.listEndpoints.mockRejectedValueOnce(new UserFacingError('Your access scope does not allow this action.'))
        await mountPage()
        expect(q('[data-testid="webhooks-denied"]')).not.toBeNull()
        await act(async () => root!.unmount())
        root = null
        container?.remove()
        h.listEndpoints.mockRejectedValueOnce(new UserFacingError('Failed to load webhook endpoints'))
        await mountPage()
        expect(q('[role="alert"]')?.textContent).toContain('Failed to load webhook endpoints')
        await click(button(/^Retry/)!)
        expect(q('[data-testid="webhooks-empty"]')).not.toBeNull()
    })

    it('refuses a non-https or private address before calling the server', async () => {
        await mountPage()
        await fillAndSubmit('http://hooks.acme.com')
        expect(text()).toContain('must start with https://')
        await fillAndSubmit('https://erp.corp')
        expect(text()).toContain('private network')
        expect(h.createEndpoint).not.toHaveBeenCalled()
    })

    it('needs at least one event', async () => {
        await mountPage()
        for (const type of WEBHOOK_EVENT_TYPES) await click(q(`#webhooks-new-${type.replace('.', '\\.')}`) as HTMLElement)
        await fillAndSubmit()
        expect(text()).toContain('Choose at least one LR change')
        expect(h.createEndpoint).not.toHaveBeenCalled()
    })

    it('creates with all events by default and shows the secret once, never in a toast or log', async () => {
        h.createEndpoint.mockResolvedValue({ ok: true, replay: false, endpointId: 'w-1', secret: SECRET })
        await mountPage()
        await fillAndSubmit()
        const call = h.createEndpoint.mock.calls[0][0]
        expect(call).toMatchObject({ name: 'Acme SAP', url: 'https://hooks.acme.com/truckopti', events: [...WEBHOOK_EVENT_TYPES] })
        expect(typeof call.idempotencyKey).toBe('string')
        expect(q('[data-testid="webhooks-secret-value"]')?.textContent).toBe(SECRET)
        for (const c of [...h.toastSuccess.mock.calls, ...h.toastError.mock.calls, ...h.logError.mock.calls]) {
            expect(JSON.stringify(c)).not.toContain(SECRET)
        }
        await click(button(/I have saved it/)!)
        expect(q('[data-testid="webhooks-secret-panel"]')).toBeNull()
        expect(text()).not.toContain(SECRET)
    })

    it('retries a failed create with the same key and starts a new key after a result', async () => {
        h.createEndpoint.mockRejectedValueOnce(new Error('network'))
        h.createEndpoint.mockResolvedValueOnce({ ok: false, error: 'name_exists', message: 'An endpoint with this name already exists. Choose a different name.' })
        h.createEndpoint.mockResolvedValueOnce({ ok: false, error: 'name_exists', message: 'x' })
        await mountPage()
        await fillAndSubmit()
        await fillAndSubmit()
        expect(text()).toContain('already exists')
        await fillAndSubmit()
        const keys = h.createEndpoint.mock.calls.map((c) => c[0].idempotencyKey)
        expect(keys[0]).toBe(keys[1])
        expect(keys[2]).not.toBe(keys[1])
    })

    it('hides the form at the endpoint limit', async () => {
        h.listEndpoints.mockResolvedValue([1, 2, 3, 4, 5].map((n) => ep(`w-${n}`, `E${n}`)).concat([ep('w-6', 'Old', 'revoked')]))
        await mountPage()
        expect(q('[data-testid="webhooks-at-limit"]')).not.toBeNull()
        expect(q('#webhooks-name')).toBeNull()
    })

    it('pauses only after confirming, with the expected version', async () => {
        h.listEndpoints.mockResolvedValue([ep('w-1', 'Acme')])
        h.setStatus.mockResolvedValue({ ok: true, status: 'paused', version: 3 })
        await mountPage()
        await click(button(/^Pause Acme/)!)
        expect(h.setStatus).not.toHaveBeenCalled()
        await click(button(/^Pause endpoint/)!)
        expect(h.setStatus).toHaveBeenCalledWith('w-1', 'paused', 2)
        expect(h.toastSuccess).toHaveBeenCalledWith('Endpoint paused')
    })

    it('explains a self-paused endpoint and offers Resume', async () => {
        h.listEndpoints.mockResolvedValue([ep('w-1', 'Acme', 'paused', { paused_reason: 'failing', failure_streak: 5 })])
        h.setStatus.mockResolvedValue({ ok: true, status: 'active', version: 3 })
        await mountPage()
        expect(text()).toContain('Paused: kept failing')
        expect(text()).toContain('5 deliveries in a row failed')
        expect(button(/^Send a test event to Acme/)!.disabled).toBe(true)
        await click(button(/^Resume Acme/)!)
        await click(button(/^Resume endpoint/)!)
        expect(h.setStatus).toHaveBeenCalledWith('w-1', 'active', 2)
    })

    it('revokes after confirming and shows no actions on a revoked endpoint', async () => {
        h.listEndpoints.mockResolvedValueOnce([ep('w-1', 'Acme')]).mockResolvedValue([ep('w-1', 'Acme', 'revoked')])
        h.setStatus.mockResolvedValue({ ok: true, status: 'revoked', version: 3 })
        await mountPage()
        await click(button(/^Revoke Acme/)!)
        expect(text()).toContain('Revoking is final')
        await click(button(/^Revoke permanently/)!)
        expect(h.setStatus).toHaveBeenCalledWith('w-1', 'revoked', 2)
        expect(button(/^Revoke Acme/)).toBeUndefined()
        expect(text()).toContain('was revoked')
    })

    it('rotates the secret and shows the new one', async () => {
        h.listEndpoints.mockResolvedValue([ep('w-1', 'Acme')])
        h.rotateSecret.mockResolvedValue({ ok: true, secret: SECRET, version: 3 })
        await mountPage()
        await click(button(/^Rotate secret for Acme/)!)
        await click(button(/^Rotate secret$/)!)
        expect(h.rotateSecret).toHaveBeenCalledWith('w-1', 2)
        expect(q('[data-testid="webhooks-secret-value"]')?.textContent).toBe(SECRET)
    })

    it('a refused row action shows its message on the row', async () => {
        h.listEndpoints.mockResolvedValue([ep('w-1', 'Acme')])
        h.setStatus.mockResolvedValue({ ok: false, error: 'version_conflict', message: 'This endpoint changed. Reload to continue.' })
        await mountPage()
        await click(button(/^Pause Acme/)!)
        await click(button(/^Pause endpoint/)!)
        expect(q('[data-testid="webhooks-endpoint-w-1"] [role="alert"]')?.textContent).toContain('This endpoint changed')
    })

    it('MONEY-20: says sending starts after launch while dispatch is off, and says a test is saved, not queued', async () => {
        h.listEndpoints.mockResolvedValue([ep('w-1', 'Acme')])
        h.sendTest.mockResolvedValue({ ok: true, deliveryId: 'd-9', replay: false })
        await mountPage()
        const notice = q('[data-testid="webhooks-dispatch-off"]')
        expect(notice?.getAttribute('role')).toBe('status')
        expect(notice?.textContent).toContain('Sending starts after launch')
        await click(button(/^Send a test event to Acme/)!)
        expect(h.toastSuccess).toHaveBeenCalledWith('Test event saved. Sending starts after launch.')
    })

    it('MONEY-20: hides the after-launch notice once dispatch is switched on', async () => {
        vi.stubEnv('VITE_WEBHOOK_DISPATCH_ENABLED', 'true')
        await mountPage()
        expect(q('[data-testid="webhooks-dispatch-off"]')).toBeNull()
    })

    it('sends a test and refreshes open deliveries', async () => {
        vi.stubEnv('VITE_WEBHOOK_DISPATCH_ENABLED', 'true')
        h.listEndpoints.mockResolvedValue([ep('w-1', 'Acme')])
        h.sendTest.mockResolvedValue({ ok: true, deliveryId: 'd-9', replay: false })
        await mountPage()
        await click(button(/Show recent deliveries for Acme/)!)
        expect(h.listDeliveries).toHaveBeenCalledTimes(1)
        await click(button(/^Send a test event to Acme/)!)
        expect(h.sendTest).toHaveBeenCalledWith('w-1')
        expect(h.toastSuccess).toHaveBeenCalledWith('Test event queued')
        expect(h.listDeliveries).toHaveBeenCalledTimes(2)
    })

    it('edits the address and events with the expected version', async () => {
        h.listEndpoints.mockResolvedValue([ep('w-1', 'Acme')])
        h.updateEndpoint.mockResolvedValue({ ok: true, version: 3 })
        await mountPage()
        await click(button(/^Edit Acme/)!)
        await setValue(q('#webhooks-edit-url-w-1') as HTMLInputElement, 'https://new.acme.com/hook')
        await click(q('#webhooks-edit-w-1-consignment\\.created') as HTMLElement)
        await click(button(/^Save$/)!)
        expect(h.updateEndpoint).toHaveBeenCalledWith('w-1', 'https://new.acme.com/hook', WEBHOOK_EVENT_TYPES.filter((t) => t !== 'consignment.created'), 2)
        expect(q('[data-testid="webhooks-edit-w-1"]')).toBeNull()
    })

    it('lists recent deliveries with plain-language results', async () => {
        h.listEndpoints.mockResolvedValue([ep('w-1', 'Acme')])
        h.listDeliveries.mockResolvedValue([
            { id: 'd-1', endpoint_id: 'w-1', event_type: 'consignment.delivered', status: 'delivered', attempts: 1, next_attempt_at: '2026-12-03T00:00:00Z', last_status_code: 200, last_error: null, created_at: '2026-12-03T00:00:00Z', delivered_at: '2026-12-03T00:00:01Z', grNumber: 'GR-12' },
            { id: 'd-2', endpoint_id: 'w-1', event_type: 'consignment.in_transit', status: 'pending', attempts: 2, next_attempt_at: '2026-12-03T00:30:00Z', last_status_code: null, last_error: 'timeout', created_at: '2026-12-03T00:00:00Z', delivered_at: null, grNumber: 'GR-13' },
            { id: 'd-3', endpoint_id: 'w-1', event_type: 'ping', status: 'failed', attempts: 1, next_attempt_at: '2026-12-03T00:00:00Z', last_status_code: 404, last_error: 'HTTP 404', created_at: '2026-12-03T00:00:00Z', delivered_at: null, grNumber: null },
        ])
        await mountPage()
        await click(button(/Show recent deliveries for Acme/)!)
        expect(q('[data-testid="webhooks-delivery-d-1"]')?.textContent).toContain('GR-12')
        expect(q('[data-testid="webhooks-delivery-d-1"]')?.textContent).toContain('Answered 200')
        expect(q('[data-testid="webhooks-delivery-d-2"]')?.textContent).toContain('No answer within 10 seconds')
        expect(q('[data-testid="webhooks-delivery-d-2"]')?.textContent).toContain('try 3 of 8')
        expect(q('[data-testid="webhooks-delivery-d-3"]')?.textContent).toContain('Test')
        expect(q('[data-testid="webhooks-delivery-d-3"]')?.textContent).toContain('Answered 404')
    })

    it('a plan without integrations disables adding, and a plan refusal shows the upgrade prompt', async () => {
        await mountPage(gateFor('active', { features: { erp: false } }))
        expect((q('#webhooks-create-submit') as HTMLButtonElement).disabled).toBe(true)
        await act(async () => root!.unmount())
        root = null
        container?.remove()
        h.listEndpoints.mockResolvedValue([ep('w-1', 'Acme')])
        h.sendTest.mockRejectedValue(sbError(SB004_ERROR))
        await mountPage()
        await click(button(/^Send a test event to Acme/)!)
        expect(q('[role="alert"]')?.textContent).toContain('Growth plan')
        expect(h.toastError).not.toHaveBeenCalled()
    })

    it("a slow deliveries answer for one endpoint never shows under another", async () => {
        h.listEndpoints.mockResolvedValue([ep('w-1', 'Acme'), ep('w-2', 'Beta')])
        const row = (id: string, endpoint: string, gr: string) => ({ id, endpoint_id: endpoint, event_type: 'consignment.delivered', status: 'delivered', attempts: 1, next_attempt_at: '2026-12-03T00:00:00Z', last_status_code: 200, last_error: null, created_at: '2026-12-03T00:00:00Z', delivered_at: '2026-12-03T00:00:01Z', grNumber: gr })
        let finishA: (rows: unknown[]) => void = () => {}
        h.listDeliveries.mockImplementation((id: string) =>
            id === 'w-1' ? new Promise((r) => { finishA = r }) : Promise.resolve([row('d-b', 'w-2', 'GR-B')])
        )
        await mountPage()
        await click(button(/Show recent deliveries for Acme/)!)
        await click(button(/Show recent deliveries for Beta/)!)
        expect(q('[data-testid="webhooks-delivery-d-b"]')?.textContent).toContain('GR-B')
        await act(async () => {
            finishA([row('d-a', 'w-1', 'GR-A')])
            await new Promise((r) => setTimeout(r, 0))
        })
        expect(q('[data-testid="webhooks-delivery-d-a"]')).toBeNull()
        expect(q('[data-testid="webhooks-delivery-d-b"]')?.textContent).toContain('GR-B')
    })
})
