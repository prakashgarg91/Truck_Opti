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

/** Every A and AAAA address a host name resolves to. Throws or returns [] when it cannot be resolved. */
export type ResolveLike = (host: string) => Promise<string[]>

function ipv4Parts(ip: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip)
  if (!m) return null
  const parts = m.slice(1).map(Number)
  return parts.every((n) => n <= 255) ? parts : null
}

function isPublicIpv4(parts: number[]): boolean {
  const [a, b, c] = parts
  if (a === 0 || a === 10 || a === 127) return false // this network, private, loopback
  if (a === 100 && b >= 64 && b <= 127) return false // carrier-grade NAT
  if (a === 169 && b === 254) return false // link-local, cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return false // private
  if (a === 192 && b === 168) return false // private
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false // IETF protocol, TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return false // 6to4 relay
  if (a === 198 && (b === 18 || b === 19)) return false // benchmarking
  if (a === 198 && b === 51 && c === 100) return false // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false // TEST-NET-3
  if (a >= 224) return false // multicast, reserved, broadcast
  return true
}

/** Expands an IPv6 address to 8 groups, or null when it is not one. A dotted IPv4 tail counts as 2 groups. */
function ipv6Groups(ip: string): number[] | null {
  let text = ip.toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '')
  if (!text.includes(':')) return null
  const lastColon = text.lastIndexOf(':')
  const last = text.slice(lastColon + 1)
  if (last.includes('.')) {
    const v4 = ipv4Parts(last)
    if (!v4) return null
    const hex = (n: number) => n.toString(16)
    text = `${text.slice(0, lastColon + 1)}${hex((v4[0] << 8) | v4[1])}:${hex((v4[2] << 8) | v4[3])}`
  }
  const halves = text.split('::')
  if (halves.length > 2) return null
  const parse = (part: string) => (part === '' ? [] : part.split(':'))
  const head = parse(halves[0])
  const rest = halves.length === 2 ? parse(halves[1]) : []
  const missing = 8 - head.length - rest.length
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null
  const groups: number[] = []
  for (const g of [...head, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...rest]) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null
    groups.push(parseInt(g, 16))
  }
  return groups
}

/**
 * True only for an address on the public internet. Loopback, private, link-local, carrier-grade NAT,
 * documentation, multicast and unspecified addresses are refused, including IPv4 hidden inside IPv6
 * (mapped, compatible, NAT64). Anything that does not parse is refused.
 */
export function isPublicAddress(ip: string): boolean {
  const v4 = ipv4Parts(ip)
  if (v4) return isPublicIpv4(v4)
  const g = ipv6Groups(ip)
  if (!g) return false
  const embedded = [(g[6] >> 8) & 255, g[6] & 255, (g[7] >> 8) & 255, g[7] & 255]
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0 || g[5] === 0xffff)) {
    // ::, ::1, ::a.b.c.d (compatible), ::ffff:a.b.c.d (mapped)
    if (g[5] === 0 && g[6] === 0 && g[7] <= 1) return false
    return isPublicIpv4(embedded)
  }
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return isPublicIpv4(embedded) // NAT64
  if ((g[0] & 0xfe00) === 0xfc00) return false // unique local
  if ((g[0] & 0xffc0) === 0xfe80) return false // link-local
  if ((g[0] & 0xff00) === 0xff00) return false // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return false // documentation
  if (g[0] === 0x2002) return isPublicIpv4([g[1] >> 8, g[1] & 255, g[2] >> 8, g[2] & 255]) // 6to4
  if (g[0] === 0x2001 && g[1] === 0) return false // Teredo
  if (g[0] === 0x0100 && g.slice(1, 4).every((x) => x === 0)) return false // discard-only
  return true
}

/**
 * Resolves the URL's host and refuses it unless every address is public. Returns null when the host may be
 * used, or the error to record. The check runs just before each send; fetch then resolves again on its
 * own, so a host whose DNS changes between the two (rebinding) is not fully stopped here. The other limits
 * still hold for such a host: redirects are not followed, the answer's body is never read, and only the
 * status code is kept.
 */
export async function hostAddressProblem(resolve: ResolveLike, url: string): Promise<'dns_failed' | 'private_address' | null> {
  let host: string
  try {
    host = new URL(url).hostname
  } catch {
    return 'dns_failed'
  }
  const literal = host.replace(/^\[|\]$/g, '')
  if (ipv4Parts(literal) || ipv6Groups(literal)) return isPublicAddress(literal) ? null : 'private_address'
  let addresses: string[]
  try {
    addresses = await resolve(host)
  } catch {
    return 'dns_failed'
  }
  if (!Array.isArray(addresses) || addresses.length === 0) return 'dns_failed'
  return addresses.every((a) => typeof a === 'string' && isPublicAddress(a)) ? null : 'private_address'
}

/**
 * Signs and sends one delivery. Never throws. 2xx is success. Redirects are not followed (a 3xx is a
 * failure), the URL and the addresses its host resolves to are checked before sending, and only the status
 * code is kept from the answer.
 */
export async function sendDelivery(
  fetchImpl: FetchLike,
  resolveImpl: ResolveLike,
  delivery: ClaimedDelivery,
  nowSeconds: number,
  timeoutMs = DELIVERY_TIMEOUT_MS,
): Promise<AttemptResult> {
  const problem = webhookUrlProblem(delivery.url)
  if (problem) return { ok: false, statusCode: null, error: 'invalid_url' }
  const addressProblem = await hostAddressProblem(resolveImpl, delivery.url)
  if (addressProblem) return { ok: false, statusCode: null, error: addressProblem }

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
