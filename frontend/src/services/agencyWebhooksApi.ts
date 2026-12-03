import { supabase } from '../lib/supabase'
import { UserFacingError } from '../utils/userFacingError'
import { throwIfSubscriptionError } from '../lib/subscriptionGuard'
import { URL_PROBLEM_MESSAGES, WEBHOOK_EVENT_TYPES, type UrlProblem, type WebhookEventType } from '../lib/webhooks'

/**
 * Outgoing webhooks (#70 item 7): reads over RLS plus the SECURITY DEFINER commands of
 * 20261203080000_agency_webhooks.sql.
 *
 * Result contract (same as agencyErpApi): a business refusal is a typed RESULT, never an exception;
 * controlled database exceptions surface an approved plain message; anything else collapses to the
 * caller's fallback.
 *
 * SECRET HANDLING: create and rotate return the signing secret exactly once. It is only ever placed in
 * the typed result; never logged and never put in an error message. signing_secret is not selectable and
 * is never named in a select list here.
 */

export type EndpointStatus = 'active' | 'paused' | 'revoked'
export type DeliveryStatus = 'pending' | 'delivered' | 'failed'

export interface EndpointRow {
    id: string
    name: string
    url: string
    events: WebhookEventType[]
    status: EndpointStatus
    paused_reason: 'manual' | 'failing' | null
    secret_hint: string
    failure_streak: number
    version: number
    created_at: string
}

export interface DeliveryRow {
    id: string
    endpoint_id: string
    event_type: string
    status: DeliveryStatus
    attempts: number
    next_attempt_at: string
    last_status_code: number | null
    last_error: string | null
    created_at: string
    delivered_at: string | null
    grNumber: string | null
}

export type WebhookErrorCode =
    | 'idempotency_key_reused'
    | 'name_required'
    | 'invalid_url'
    | 'invalid_events'
    | 'name_exists'
    | 'too_many_endpoints'
    | 'endpoint_not_found'
    | 'endpoint_revoked'
    | 'endpoint_not_active'
    | 'invalid_status'
    | 'version_conflict'
    | 'illegal_transition'
    | 'unknown'

export type Refusal = { ok: false; error: WebhookErrorCode; message: string; currentVersion?: number }

export type CreateEndpointResult = { ok: true; replay: boolean; endpointId: string; secret: string | null } | Refusal
export type VersionResult = { ok: true; version: number } | Refusal
export type SetStatusResult = { ok: true; status: EndpointStatus; version: number } | Refusal
export type RotateResult = { ok: true; secret: string; version: number } | Refusal
export type SendTestResult = { ok: true; deliveryId: string; replay: boolean } | Refusal

const ERROR_MESSAGES: Readonly<Record<Exclude<WebhookErrorCode, 'unknown'>, string>> = Object.freeze({
    idempotency_key_reused: 'This request was already used for something else. Try the action again.',
    name_required: 'Enter an endpoint name of up to 60 characters.',
    invalid_url: 'This address cannot be used.',
    invalid_events: 'Choose at least one event to send.',
    name_exists: 'An endpoint with this name already exists. Choose a different name.',
    too_many_endpoints: 'You can have up to 5 endpoints. Revoke one you no longer use first.',
    endpoint_not_found: 'This endpoint could not be found. Reload to continue.',
    endpoint_revoked: 'This endpoint was revoked and can no longer be changed.',
    endpoint_not_active: 'Resume this endpoint before sending a test.',
    invalid_status: 'That status is not recognised. Reload the page and try again.',
    version_conflict: 'This endpoint changed. Reload to continue.',
    illegal_transition: 'That change is not allowed for this endpoint.',
})

const CONTROLLED_EXCEPTIONS: ReadonlySet<string> = new Set([
    'Agency approval is required.',
    'Your access scope does not allow this action.',
    'No agency profile found for this account.',
    'Multiple agency profiles found for this account.',
    'Sign-in is required.',
    'Idempotency key is required.',
])

const KNOWN_CODES: ReadonlySet<string> = new Set(Object.keys(ERROR_MESSAGES))
const STATUSES: ReadonlySet<string> = new Set(['active', 'paused', 'revoked'])
const DELIVERY_STATUSES: ReadonlySet<string> = new Set(['pending', 'delivered', 'failed'])
const EVENT_SET: ReadonlySet<string> = new Set(WEBHOOK_EVENT_TYPES)

/** Commands guarded by agency_subscription_assert('erp'). Pause and revoke always stay open. */
const SUBSCRIPTION_GUARDED: ReadonlySet<string> = new Set([
    'agency_webhook_endpoint_create',
    'agency_webhook_endpoint_rotate_secret',
    'agency_webhook_endpoint_send_test',
    'agency_webhook_endpoint_set_status',
])

interface Envelope {
    ok?: unknown
    error?: unknown
    [key: string]: unknown
}

type RpcClient = {
    rpc: (name: string, params: Record<string, unknown>) => Promise<{ data: unknown; error: { message?: unknown } | null }>
}

async function callRpc(name: string, args: Record<string, unknown>, fallback: string): Promise<Envelope> {
    const client = supabase as unknown as RpcClient
    const { data, error } = await client.rpc(name, args)
    if (error) {
        if (SUBSCRIPTION_GUARDED.has(name)) throwIfSubscriptionError(error)
        const message = error.message
        throw new UserFacingError(typeof message === 'string' && CONTROLLED_EXCEPTIONS.has(message) ? message : fallback)
    }
    const envelope = (Array.isArray(data) ? data[0] : data) as Envelope | null | undefined
    if (!envelope || typeof envelope.ok !== 'boolean') throw new UserFacingError(fallback)
    return envelope
}

function refusal(envelope: Envelope, fallback: string): Refusal {
    const raw = envelope.error
    const code: WebhookErrorCode = typeof raw === 'string' && KNOWN_CODES.has(raw) ? (raw as WebhookErrorCode) : 'unknown'
    let message = code === 'unknown' ? fallback : ERROR_MESSAGES[code]
    if (code === 'invalid_url' && typeof envelope.reason === 'string' && envelope.reason in URL_PROBLEM_MESSAGES) {
        message = URL_PROBLEM_MESSAGES[envelope.reason as UrlProblem]
    }
    return {
        ok: false,
        error: code,
        message,
        ...(typeof envelope.current_version === 'number' ? { currentVersion: envelope.current_version } : {}),
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseEndpoint(row: unknown): EndpointRow | null {
    if (!isRecord(row)) return null
    const { id, name, url, events, status, paused_reason, secret_hint, failure_streak, version, created_at } = row
    if (
        typeof id !== 'string' ||
        typeof name !== 'string' ||
        typeof url !== 'string' ||
        !Array.isArray(events) ||
        typeof status !== 'string' ||
        !STATUSES.has(status) ||
        typeof secret_hint !== 'string' ||
        typeof version !== 'number' ||
        typeof created_at !== 'string'
    ) {
        return null
    }
    return {
        id,
        name,
        url,
        events: events.filter((e): e is WebhookEventType => typeof e === 'string' && EVENT_SET.has(e)),
        status: status as EndpointStatus,
        paused_reason: paused_reason === 'manual' || paused_reason === 'failing' ? paused_reason : null,
        secret_hint,
        failure_streak: typeof failure_streak === 'number' ? failure_streak : 0,
        version,
        created_at,
    }
}

function parseDelivery(row: unknown): DeliveryRow | null {
    if (!isRecord(row)) return null
    const { id, endpoint_id, event_type, status, attempts, next_attempt_at, last_status_code, last_error, created_at, delivered_at, payload } = row
    if (
        typeof id !== 'string' ||
        typeof endpoint_id !== 'string' ||
        typeof event_type !== 'string' ||
        typeof status !== 'string' ||
        !DELIVERY_STATUSES.has(status) ||
        typeof attempts !== 'number' ||
        typeof next_attempt_at !== 'string' ||
        typeof created_at !== 'string'
    ) {
        return null
    }
    const data = isRecord(payload) && isRecord(payload.data) ? payload.data : null
    return {
        id,
        endpoint_id,
        event_type,
        status: status as DeliveryStatus,
        attempts,
        next_attempt_at,
        last_status_code: typeof last_status_code === 'number' ? last_status_code : null,
        last_error: typeof last_error === 'string' ? last_error : null,
        created_at,
        delivered_at: typeof delivered_at === 'string' ? delivered_at : null,
        grNumber: data && typeof data.gr_number === 'string' ? data.gr_number : null,
    }
}

type Query = {
    eq: (c: string, v: string) => Query
    order: (c: string, o: { ascending: boolean }) => Query
    limit: (n: number) => Promise<{ data: unknown; error: unknown }>
} & PromiseLike<{ data: unknown; error: unknown }>

function from(table: string, columns: string): Query {
    const client = supabase as unknown as { from: (name: string) => { select: (cols: string) => Query } }
    return client.from(table).select(columns)
}

// signing_secret and idempotency_key are deliberately NOT listed.
const ENDPOINT_COLUMNS = 'id,name,url,events,status,paused_reason,secret_hint,failure_streak,version,created_at'
const DELIVERY_COLUMNS =
    'id,endpoint_id,event_type,status,attempts,next_attempt_at,last_status_code,last_error,created_at,delivered_at,payload'
export const DELIVERY_LIMIT = 20

export const agencyWebhooksApi = {
    async listEndpoints(): Promise<EndpointRow[]> {
        const { data, error } = await from('agency_webhook_endpoints', ENDPOINT_COLUMNS).order('created_at', { ascending: false })
        if (error) throw new UserFacingError('Failed to load webhook endpoints')
        return (Array.isArray(data) ? data : []).map(parseEndpoint).filter((r): r is EndpointRow => r !== null)
    },

    async listDeliveries(endpointId: string): Promise<DeliveryRow[]> {
        const { data, error } = await from('agency_webhook_deliveries', DELIVERY_COLUMNS)
            .eq('endpoint_id', endpointId)
            .order('created_at', { ascending: false })
            .limit(DELIVERY_LIMIT)
        if (error) throw new UserFacingError('Failed to load deliveries')
        return (Array.isArray(data) ? data : []).map(parseDelivery).filter((r): r is DeliveryRow => r !== null)
    },

    async createEndpoint(input: { name: string; url: string; events: WebhookEventType[]; idempotencyKey: string }): Promise<CreateEndpointResult> {
        const fallback = 'Failed to add the endpoint'
        const envelope = await callRpc(
            'agency_webhook_endpoint_create',
            { p_name: input.name, p_url: input.url, p_events: input.events, p_idempotency_key: input.idempotencyKey },
            fallback
        )
        if (envelope.ok === true) {
            const { endpoint_id: id, secret } = envelope
            if (typeof id === 'string' && (secret === null || secret === undefined || (typeof secret === 'string' && secret.length > 0))) {
                return { ok: true, replay: envelope.replay === true, endpointId: id, secret: typeof secret === 'string' ? secret : null }
            }
            throw new UserFacingError(fallback)
        }
        return refusal(envelope, fallback)
    },

    async updateEndpoint(endpointId: string, url: string, events: WebhookEventType[], expectedVersion: number): Promise<VersionResult> {
        const fallback = 'Failed to save the endpoint'
        const envelope = await callRpc(
            'agency_webhook_endpoint_update',
            { p_endpoint_id: endpointId, p_url: url, p_events: events, p_expected_version: expectedVersion },
            fallback
        )
        if (envelope.ok === true) {
            if (typeof envelope.version === 'number') return { ok: true, version: envelope.version }
            throw new UserFacingError(fallback)
        }
        return refusal(envelope, fallback)
    },

    async setStatus(endpointId: string, toStatus: EndpointStatus, expectedVersion: number): Promise<SetStatusResult> {
        const fallback = 'Failed to change the endpoint'
        const envelope = await callRpc(
            'agency_webhook_endpoint_set_status',
            { p_endpoint_id: endpointId, p_to_status: toStatus, p_expected_version: expectedVersion },
            fallback
        )
        if (envelope.ok === true) {
            const { status, version } = envelope
            if (typeof status === 'string' && STATUSES.has(status) && typeof version === 'number') {
                return { ok: true, status: status as EndpointStatus, version }
            }
            throw new UserFacingError(fallback)
        }
        return refusal(envelope, fallback)
    },

    async rotateSecret(endpointId: string, expectedVersion: number): Promise<RotateResult> {
        const fallback = 'Failed to rotate the secret'
        const envelope = await callRpc(
            'agency_webhook_endpoint_rotate_secret',
            { p_endpoint_id: endpointId, p_expected_version: expectedVersion },
            fallback
        )
        if (envelope.ok === true) {
            const { secret, version } = envelope
            if (typeof secret === 'string' && secret.length > 0 && typeof version === 'number') return { ok: true, secret, version }
            throw new UserFacingError(fallback)
        }
        return refusal(envelope, fallback)
    },

    async sendTest(endpointId: string): Promise<SendTestResult> {
        const fallback = 'Failed to queue a test event'
        const envelope = await callRpc('agency_webhook_endpoint_send_test', { p_endpoint_id: endpointId }, fallback)
        if (envelope.ok === true) {
            if (typeof envelope.delivery_id === 'string') return { ok: true, deliveryId: envelope.delivery_id, replay: envelope.replay === true }
            throw new UserFacingError(fallback)
        }
        return refusal(envelope, fallback)
    },
}
