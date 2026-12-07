/**
 * Outgoing webhooks (#70 item 7): the screen's copy of the URL rules and the labels.
 * The rules are the same as supabase/functions/_shared/webhooks.ts and public.agency_webhook_url_problem;
 * webhooks.test.ts checks the two TypeScript copies agree. The database decides in the end.
 */

export const WEBHOOK_EVENTS = [
  { type: 'consignment.created', label: 'LR created' },
  { type: 'consignment.picked_up', label: 'Picked up' },
  { type: 'consignment.in_transit', label: 'In transit' },
  { type: 'consignment.delivered', label: 'Delivered' },
  { type: 'consignment.receipt_confirmed', label: 'Receipt confirmed' },
  { type: 'consignment.disputed', label: 'Disputed' },
] as const

export type WebhookEventType = (typeof WEBHOOK_EVENTS)[number]['type']

export const WEBHOOK_EVENT_TYPES: readonly WebhookEventType[] = WEBHOOK_EVENTS.map((e) => e.type)

/**
 * MONEY-20: the webhook-dispatch function stays undeployed for the pilot (USER-REQUIREMENTS ruling), so queued
 * deliveries are not sent yet. The build-time platform flag VITE_WEBHOOK_DISPATCH_ENABLED turns sending on in the
 * screen's copy; anything but exactly "true" means off (fail closed).
 */
export function webhookDispatchEnabled(flag: string | undefined): boolean {
  return flag === 'true'
}

export const MAX_LIVE_ENDPOINTS = 5
export const MAX_ATTEMPTS = 8

export type UrlProblem =
  | 'url_required'
  | 'url_too_long'
  | 'url_invalid'
  | 'url_not_https'
  | 'url_has_credentials'
  | 'url_ip_address'
  | 'url_port'
  | 'url_private_host'

export const URL_PROBLEM_MESSAGES: Readonly<Record<UrlProblem, string>> = Object.freeze({
  url_required: 'Enter the address that should receive the events.',
  url_too_long: 'Keep the address to 500 characters or fewer.',
  url_invalid: 'This does not look like a web address. Check it and try again.',
  url_not_https: 'The address must start with https:// so the events travel encrypted.',
  url_has_credentials: 'Remove the user name and password from the address. Each request is signed instead.',
  url_ip_address: 'Use a host name such as hooks.yourclient.com, not an IP address.',
  url_port: 'Use the standard https port. Remove the :port part of the address.',
  url_private_host: 'This address only works inside a private network. Use a public address.',
})

const HOST_PATTERN = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/
const PRIVATE_SUFFIX = /\.(localhost|local|internal|intranet|lan|home|corp|home\.arpa|test|invalid|example)$/

/** Why a URL may not be used, or null when it may. */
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

export function eventLabel(type: string): string {
  if (type === 'ping') return 'Test'
  return WEBHOOK_EVENTS.find((e) => e.type === type)?.label ?? type
}

/** "All LR changes" or the labels in the fixed order. */
export function describeEvents(types: readonly string[]): string {
  const known = WEBHOOK_EVENTS.filter((e) => types.includes(e.type))
  if (known.length === WEBHOOK_EVENTS.length) return 'All LR changes'
  return known.map((e) => e.label).join(', ') || 'No events'
}

/** Plain words for a delivery's last error, as recorded by the sender. */
export function describeDeliveryError(error: string | null, statusCode: number | null): string | null {
  if (!error) return null
  if (error === 'timeout') return 'No answer within 10 seconds'
  if (error === 'connection_failed') return 'Could not connect'
  if (error === 'redirect_not_followed') return `Answered with a redirect (${statusCode ?? '3xx'}); redirects are not followed`
  if (error === 'invalid_url') return 'The address is not allowed'
  if (error === 'private_address') return 'The address points to a private network'
  if (error === 'dns_failed') return 'The host name could not be found'
  if (error === 'endpoint_revoked') return 'Stopped: the endpoint was revoked'
  if (error === 'no_result') return 'The last try did not report back'
  if (/^HTTP \d{3}$/.test(error)) return `Answered ${error.slice(5)}`
  return 'Failed'
}

/** The receiver's check, as shown on the Webhooks page. Node.js, no packages. */
export const VERIFY_SNIPPET = `// Node.js: check a TruckOpti webhook before trusting it
const crypto = require('crypto')

function verifyTruckOpti(rawBody, signatureHeader, secret) {
  const parts = Object.fromEntries(signatureHeader.split(',').map((p) => p.trim().split('=')))
  const t = Number(parts.t)
  if (!t || Math.abs(Date.now() / 1000 - t) > 300) return false // older than 5 minutes
  const expected = crypto.createHmac('sha256', secret).update(t + '.' + rawBody).digest('hex')
  const given = Buffer.from(parts.v1 || '', 'hex')
  return given.length === 32 && crypto.timingSafeEqual(given, Buffer.from(expected, 'hex'))
}

// rawBody: the request body exactly as received (before JSON.parse)
// signatureHeader: req.headers['truckopti-signature']
// Answer 2xx quickly. Use the TruckOpti-Delivery header to ignore a repeat.`
