import { beforeEach, describe, expect, it, vi } from 'vitest'

const rpcMock = vi.hoisted(() => vi.fn())
const fromMock = vi.hoisted(() => vi.fn())

// Wrappers fail loudly unless the service calls supabase.rpc / supabase.from as methods.
vi.mock('../lib/supabase', () => {
    const client: Record<string, unknown> = {}
    client.rpc = function (this: unknown, ...args: unknown[]) {
        if (this !== client) throw new TypeError('supabase.rpc called without its client as this')
        return rpcMock(...args)
    }
    client.from = function (this: unknown, ...args: unknown[]) {
        if (this !== client) throw new TypeError('supabase.from called without its client as this')
        return fromMock(...args)
    }
    return { supabase: client }
})

import { agencyWebhooksApi, DELIVERY_LIMIT } from './agencyWebhooksApi'
import { UserFacingError } from '../utils/userFacingError'
import { SubscriptionLimitError } from '../lib/subscriptionGuard'
import { SB004_ERROR } from '../components/billing/testGate'

const SECRET = 'whsec_' + 'ab'.repeat(32)

const endpointRow = {
    id: 'w-1',
    name: 'Acme SAP',
    url: 'https://hooks.acme.com/t',
    events: ['consignment.created', 'consignment.delivered', 'bogus'],
    status: 'paused',
    paused_reason: 'failing',
    secret_hint: 'abab',
    failure_streak: 5,
    version: 3,
    created_at: '2026-12-03T00:00:00Z',
}

describe('agencyWebhooksApi', () => {
    beforeEach(() => {
        vi.clearAllMocks()
    })

    it('lists endpoints without ever selecting the signing secret or the idempotency key', async () => {
        const order = vi.fn().mockResolvedValue({ data: [endpointRow, { id: 'broken' }], error: null })
        const select = vi.fn().mockReturnValue({ order })
        fromMock.mockReturnValue({ select })
        const rows = await agencyWebhooksApi.listEndpoints()
        expect(fromMock).toHaveBeenCalledWith('agency_webhook_endpoints')
        const columns = select.mock.calls[0][0] as string
        expect(columns).toContain('secret_hint')
        expect(columns).not.toContain('signing_secret')
        expect(columns).not.toContain('idempotency_key')
        expect(rows).toHaveLength(1)
        expect(rows[0].events).toEqual(['consignment.created', 'consignment.delivered'])
        expect(rows[0].paused_reason).toBe('failing')
    })

    it('lists the newest deliveries for one endpoint and reads the LR number from the payload', async () => {
        const limit = vi.fn().mockResolvedValue({
            data: [
                {
                    id: 'd-1', endpoint_id: 'w-1', event_type: 'consignment.delivered', status: 'pending', attempts: 2,
                    next_attempt_at: '2026-12-03T01:00:00Z', last_status_code: 500, last_error: 'HTTP 500',
                    created_at: '2026-12-03T00:00:00Z', delivered_at: null, payload: { data: { gr_number: 'GR-7' } },
                },
            ],
            error: null,
        })
        const order = vi.fn().mockReturnValue({ limit })
        const eq = vi.fn().mockReturnValue({ order })
        const select = vi.fn().mockReturnValue({ eq })
        fromMock.mockReturnValue({ select })
        const rows = await agencyWebhooksApi.listDeliveries('w-1')
        expect(fromMock).toHaveBeenCalledWith('agency_webhook_deliveries')
        expect(eq).toHaveBeenCalledWith('endpoint_id', 'w-1')
        expect(order).toHaveBeenCalledWith('created_at', { ascending: false })
        expect(limit).toHaveBeenCalledWith(DELIVERY_LIMIT)
        expect(rows[0]).toMatchObject({ id: 'd-1', grNumber: 'GR-7', last_status_code: 500 })
    })

    it('a read error becomes a plain message', async () => {
        const order = vi.fn().mockResolvedValue({ data: null, error: { message: 'relation does not exist' } })
        fromMock.mockReturnValue({ select: vi.fn().mockReturnValue({ order }) })
        await expect(agencyWebhooksApi.listEndpoints()).rejects.toThrow('Failed to load webhook endpoints')
    })

    it('create sends the named parameters and returns the secret once', async () => {
        rpcMock.mockResolvedValue({ data: { ok: true, endpoint_id: 'w-9', secret: SECRET, replay: false }, error: null })
        const result = await agencyWebhooksApi.createEndpoint({
            name: 'Acme', url: 'https://hooks.acme.com/t', events: ['consignment.created'], idempotencyKey: 'k-1',
        })
        expect(rpcMock).toHaveBeenCalledWith('agency_webhook_endpoint_create', {
            p_name: 'Acme', p_url: 'https://hooks.acme.com/t', p_events: ['consignment.created'], p_idempotency_key: 'k-1',
        })
        expect(result).toEqual({ ok: true, replay: false, endpointId: 'w-9', secret: SECRET })
    })

    it('a replayed create carries no secret', async () => {
        rpcMock.mockResolvedValue({ data: { ok: true, endpoint_id: 'w-9', secret: null, replay: true }, error: null })
        const result = await agencyWebhooksApi.createEndpoint({ name: 'A', url: 'https://a.com', events: ['consignment.created'], idempotencyKey: 'k' })
        expect(result).toEqual({ ok: true, replay: true, endpointId: 'w-9', secret: null })
    })

    it('an invalid_url refusal explains the exact problem', async () => {
        rpcMock.mockResolvedValue({ data: { ok: false, error: 'invalid_url', reason: 'url_private_host' }, error: null })
        const result = await agencyWebhooksApi.createEndpoint({ name: 'A', url: 'https://x.local', events: ['consignment.created'], idempotencyKey: 'k' })
        expect(result).toMatchObject({ ok: false, error: 'invalid_url' })
        if (!result.ok) expect(result.message).toMatch(/private network/)
    })

    it('an unknown refusal code falls back and a version conflict keeps the current version', async () => {
        rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'weird' }, error: null })
        const a = await agencyWebhooksApi.sendTest('w-1')
        expect(a).toMatchObject({ ok: false, error: 'unknown', message: 'Failed to queue a test event' })
        rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'version_conflict', current_version: 7 }, error: null })
        const b = await agencyWebhooksApi.setStatus('w-1', 'paused', 3)
        expect(b).toMatchObject({ ok: false, error: 'version_conflict', currentVersion: 7 })
    })

    it('an uncontrolled database error never leaks; a controlled one is passed through', async () => {
        rpcMock.mockResolvedValueOnce({ data: null, error: { message: 'column x does not exist at line 4' } })
        await expect(agencyWebhooksApi.rotateSecret('w-1', 1)).rejects.toThrow('Failed to rotate the secret')
        rpcMock.mockResolvedValueOnce({ data: null, error: { message: 'Your access scope does not allow this action.' } })
        await expect(agencyWebhooksApi.updateEndpoint('w-1', 'https://a.com', ['consignment.created'], 1)).rejects.toThrow(
            'Your access scope does not allow this action.'
        )
    })

    it('a plan refusal on a guarded command is a subscription error', async () => {
        rpcMock.mockResolvedValue({ data: null, error: SB004_ERROR })
        await expect(agencyWebhooksApi.sendTest('w-1')).rejects.toBeInstanceOf(SubscriptionLimitError)
    })

    it('rotate returns the new secret and version; a malformed success is refused', async () => {
        rpcMock.mockResolvedValueOnce({ data: { ok: true, secret: SECRET, version: 4 }, error: null })
        await expect(agencyWebhooksApi.rotateSecret('w-1', 3)).resolves.toEqual({ ok: true, secret: SECRET, version: 4 })
        rpcMock.mockResolvedValueOnce({ data: { ok: true, secret: '', version: 4 }, error: null })
        await expect(agencyWebhooksApi.rotateSecret('w-1', 3)).rejects.toBeInstanceOf(UserFacingError)
    })
})
