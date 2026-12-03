// Outgoing webhooks (#70 item 7): pure helpers, no Deno globals, no network of their own.
// Runs under Deno (supabase/functions/webhook-dispatch) and under vitest/Node
// (frontend/src/lib/webhooks.test.ts). The URL rules match public.agency_webhook_url_problem.
//
// Signature scheme (documented on the Webhooks page for receivers):
//   TruckOpti-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>" with the endpoint secret>
// A receiver recomputes v1 over the raw body, compares in constant time and rejects a t more than
// 5 minutes old. TruckOpti-Delivery is unique per delivery; TruckOpti-Event is the event type.

import { hmacSha256Hex, timingSafeEqualStrings } from './razorpay.ts'

export const WEBHOOK_EVENT_TYPES = [
  'consignment.created',
  'consignment.picked_up',
  'consignment.in_transit',
  'consignment.delivered',
  'consignment.receipt_confirmed',
  'consignment.disputed',
] as const

export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number]

export const SIGNATURE_HEADER = 'TruckOpti-Signature'
export const EVENT_HEADER = 'TruckOpti-Event'
export const DELIVERY_HEADER = 'TruckOpti-Delivery'
export const USER_AGENT = 'TruckOpti-Webhooks/1'
export const SIGNATURE_TOLERANCE_SECONDS = 300
export const DELIVERY_TIMEOUT_MS = 10_000

export type UrlProblem =
  | 'url_required'
  | 'url_too_long'
  | 'url_invalid'
  | 'url_not_https'
  | 'url_has_credentials'
  | 'url_ip_address'
  | 'url_port'
  | 'url_private_host'

const HOST_PATTERN = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/
const PRIVATE_SUFFIX = /\.(localhost|local|internal|intranet|lan|home|corp|home\.arpa|test|invalid|example)$/

/** Why a URL may not be used, or null when it may. Same rules, same order, as the database. */
export function webhookUrlProblem(raw: string | null | undefined): UrlProblem | null {
  const url = raw ?? ''
  if (url === '') return 'url_required'
  if (url.length > 500) return 'url_too_long'
  // eslint-disable-next-line no-control-regex
  if (/[\s\x00-\x1f\x7f\\]/.test(url)) return 'url_invalid'
  if (url.slice(0, 8).toLowerCase() !== 'https://') return 'url_not_https'
  if (url.slice(0, 8) !== 'https://') return 'url_invalid'
  const authority = /^[^/?#]*/.exec(url.slice(8))?.[0] ?? ''
  if (authority === '') return 'url_invalid'
  if (authority.includes('@')) return 'url_has_credentials'
  if (authority.startsWith('[')) return 'url_ip_address'
  const colon = authority.indexOf(':')
  let host = (colon >= 0 ? authority.slice(0, colon) : authority).toLowerCase()
  const port = colon >= 0 ? authority.slice(colon + 1) : null
  if (port !== null && port !== '443') return 'url_port'
  host = host.replace(/\.+$/, '')
  if (/^[0-9.]+$/.test(host)) return 'url_ip_address'
  if (host === 'localhost' || PRIVATE_SUFFIX.test(host)) return 'url_private_host'
  if (host.length > 253 || !HOST_PATTERN.test(host)) return 'url_invalid'
  return null
}

/** `t=<ts>,v1=<hex>` over "<ts>.<body>". */
export async function signatureHeader(secret: string, timestampSeconds: number, body: string): Promise<string> {
  const t = Math.floor(timestampSeconds)
  const v1 = await hmacSha256Hex(secret, `${t}.${body}`)
  return `t=${t},v1=${v1}`
}

export type VerifyResult = { ok: true } | { ok: false; reason: 'malformed' | 'too_old' | 'mismatch' }

/** What a receiver does. Used by the tests and shown (as JavaScript) on the Webhooks page. */
export async function verifySignatureHeader(
  secret: string,
  header: string | null | undefined,
  body: string,
  nowSeconds: number,
  toleranceSeconds = SIGNATURE_TOLERANCE_SECONDS,
): Promise<VerifyResult> {
  if (!secret || typeof header !== 'string') return { ok: false, reason: 'malformed' }
  let t: number | null = null
  const candidates: string[] = []
  for (const part of header.split(',')) {
    const [key, value] = part.trim().split('=', 2)
    if (key === 't' && value && /^[0-9]{1,12}$/.test(value)) t = Number(value)
    if (key === 'v1' && value && /^[0-9a-f]{64}$/.test(value)) candidates.push(value)
  }
  if (t === null || candidates.length === 0) return { ok: false, reason: 'malformed' }
  if (Math.abs(nowSeconds - t) > toleranceSeconds) return { ok: false, reason: 'too_old' }
  const expected = await hmacSha256Hex(secret, `${t}.${body}`)
  return candidates.some((c) => timingSafeEqualStrings(expected, c)) ? { ok: true } : { ok: false, reason: 'mismatch' }
}

export interface ClaimedDelivery {
  deliveryId: string
  attempt: number
  eventType: string
  payload: Record<string, unknown>
  url: string
  secret: string
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Strict parse of webhook_deliveries_claim's result. Rows that do not fit are dropped, never guessed. */
export function parseClaim(data: unknown): ClaimedDelivery[] | null {
  const envelope = Array.isArray(data) ? data[0] : data
  if (!isPlainObject(envelope) || envelope.ok !== true || !Array.isArray(envelope.deliveries)) return null
  const out: ClaimedDelivery[] = []
  for (const row of envelope.deliveries) {
    if (!isPlainObject(row)) continue
    const { delivery_id, attempt, event_type, payload, url, secret } = row
    if (
      typeof delivery_id !== 'string' ||
      typeof attempt !== 'number' ||
      !Number.isInteger(attempt) ||
      typeof event_type !== 'string' ||
      !isPlainObject(payload) ||
      typeof url !== 'string' ||
      typeof secret !== 'string' ||
      secret === ''
    ) {
      continue
    }
    out.push({ deliveryId: delivery_id, attempt, eventType: event_type, payload, url, secret })
  }
  return out
}

export interface AttemptResult {
  ok: boolean
  statusCode: number | null
  error: string | null
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>

/**
 * Signs and sends one delivery. Never throws. 2xx is success. Redirects are not followed (a 3xx is a
 * failure), the URL is checked again before sending, and only the status code is kept from the answer.
 */
export async function sendDelivery(
  fetchImpl: FetchLike,
  delivery: ClaimedDelivery,
  nowSeconds: number,
  timeoutMs = DELIVERY_TIMEOUT_MS,
): Promise<AttemptResult> {
  const problem = webhookUrlProblem(delivery.url)
  if (problem) return { ok: false, statusCode: null, error: 'invalid_url' }

  const body = JSON.stringify(delivery.payload)
  const signature = await signatureHeader(delivery.secret, nowSeconds, body)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchImpl(delivery.url, {
      method: 'POST',
      body,
      redirect: 'manual',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': USER_AGENT,
        [EVENT_HEADER]: delivery.eventType,
        [DELIVERY_HEADER]: delivery.deliveryId,
        [SIGNATURE_HEADER]: signature,
      },
    })
    try {
      await res.body?.cancel()
    } catch {
      // The answer's body is never read.
    }
    const status = res.status
    if (status >= 200 && status < 300) return { ok: true, statusCode: status, error: null }
    if (status >= 300 && status < 400) return { ok: false, statusCode: status, error: 'redirect_not_followed' }
    return { ok: false, statusCode: status >= 100 && status <= 599 ? status : null, error: `HTTP ${status}` }
  } catch (error) {
    const aborted = controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')
    return { ok: false, statusCode: null, error: aborted ? 'timeout' : 'connection_failed' }
  } finally {
    clearTimeout(timer)
  }
}

/** Runs `work` over `items` with at most `limit` at a time, keeping order of results. */
export async function mapLimited<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const lanes = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const index = next
      next += 1
      results[index] = await work(items[index])
    }
  })
  await Promise.all(lanes)
  return results
}
