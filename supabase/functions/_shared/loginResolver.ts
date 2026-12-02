// Login-ID resolver helpers (audit P1-2): pure, no Deno globals, no secrets, no network.
// Runs under Deno (supabase/functions/resolve-login-identifier) and under vitest/Node
// (frontend/src/lib/loginResolver.test.ts). All decision logic of the resolver lives here;
// the Edge Function only wires HTTP, the SHA-256 digest and the two RPCs.

/** Normalized login IDs are produced by normalize_user_login_id: lowercase [a-z0-9._-]. */
export const LOGIN_IDENTIFIER_PATTERN = /^[a-z0-9._-]{1,64}$/

/**
 * Fixed-window limits. Per IP caps spraying many IDs from one client; per identifier caps
 * repeated probing of one ID. Both must pass for a lookup to run.
 */
export const LOGIN_RESOLVER_LIMITS = {
  ip: { windowSeconds: 60, maxHits: 30 },
  identifier: { windowSeconds: 300, maxHits: 10 },
} as const

export interface LoginResolverRequestError {
  status: number
  code: 'invalid_request' | 'rate_limited' | 'unavailable'
  message: string
}

export type ParsedLoginIdentifier =
  | { ok: true; identifier: string }
  | { ok: false; error: LoginResolverRequestError }

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Accepts only { identifier: string } where the identifier is a short login ID. Email-shaped
 * input is refused: the client signs in with email directly and never sends it here.
 * Any other field in the body is ignored.
 */
export function parseLoginIdentifierRequest(body: unknown): ParsedLoginIdentifier {
  const invalid: ParsedLoginIdentifier = {
    ok: false,
    error: { status: 400, code: 'invalid_request', message: 'Please enter a valid login ID.' },
  }
  if (!isRecord(body) || typeof body.identifier !== 'string') {
    return invalid
  }
  const identifier = body.identifier.trim().toLowerCase()
  if (!LOGIN_IDENTIFIER_PATTERN.test(identifier)) {
    return invalid
  }
  return { ok: true, identifier }
}

/** Reads the client address from x-forwarded-for (first hop). Falls back to "unknown". */
export function extractClientIp(forwardedFor: string | null | undefined): string {
  if (!forwardedFor) {
    return 'unknown'
  }
  const first = forwardedFor.split(',')[0]?.trim() ?? ''
  if (first.length === 0 || first.length > 64) {
    return 'unknown'
  }
  return first
}

export interface RateLimitBucket {
  bucketKey: string
  windowSeconds: number
  maxHits: number
}

/**
 * Builds the bucket keys for one lookup. identifierDigest must be a digest (never the raw login
 * ID) so the counter table does not store login IDs in plain text.
 */
export function buildRateLimitBuckets(input: { clientIp: string; identifierDigest: string }): RateLimitBucket[] {
  return [
    {
      bucketKey: `ip:${input.clientIp}`,
      windowSeconds: LOGIN_RESOLVER_LIMITS.ip.windowSeconds,
      maxHits: LOGIN_RESOLVER_LIMITS.ip.maxHits,
    },
    {
      bucketKey: `id:${input.identifierDigest}`,
      windowSeconds: LOGIN_RESOLVER_LIMITS.identifier.windowSeconds,
      maxHits: LOGIN_RESOLVER_LIMITS.identifier.maxHits,
    },
  ]
}

/**
 * The database answers "allowed" per bucket (consume_login_resolver_quota). The lookup is
 * refused when any bucket is over its limit. Every bucket is counted before this runs, so a
 * refused request still advances both counters.
 */
export function decideRateLimit(allowedByBucket: boolean[]): { allowed: boolean } {
  return { allowed: allowedByBucket.length > 0 && allowedByBucket.every(Boolean) }
}

export const RATE_LIMITED_ERROR: LoginResolverRequestError = {
  status: 429,
  code: 'rate_limited',
  message: 'Too many sign-in attempts. Please wait a few minutes and try again.',
}

export const UNAVAILABLE_ERROR: LoginResolverRequestError = {
  status: 503,
  code: 'unavailable',
  message: 'Unable to resolve this login ID right now. Please try again later.',
}

/**
 * Response body for a completed lookup. Unknown identifiers get the same shape and status as
 * known ones ({ email: null } versus { email: "<address>" }); no field reveals whether the ID
 * exists beyond the email the sign-in flow needs.
 */
export function buildResolveSuccessBody(email: string | null | undefined): { email: string | null } {
  if (typeof email !== 'string') {
    return { email: null }
  }
  const trimmed = email.trim().toLowerCase()
  return { email: trimmed.length > 0 ? trimmed : null }
}
