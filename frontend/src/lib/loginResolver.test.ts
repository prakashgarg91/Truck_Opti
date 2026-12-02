import { describe, expect, it } from 'vitest'
import {
  buildRateLimitBuckets,
  buildResolveSuccessBody,
  decideRateLimit,
  extractClientIp,
  LOGIN_RESOLVER_LIMITS,
  parseLoginIdentifierRequest,
} from '../../../supabase/functions/_shared/loginResolver.ts'

describe('parseLoginIdentifierRequest', () => {
  it('accepts a login ID and normalizes case and whitespace', () => {
    expect(parseLoginIdentifierRequest({ identifier: '  TRK-001  ' })).toEqual({ ok: true, identifier: 'trk-001' })
    expect(parseLoginIdentifierRequest({ identifier: '  Trk.001_a  ' })).toEqual({ ok: true, identifier: 'trk.001_a' })
  })

  it('refuses email-shaped identifiers and any character outside the login ID alphabet', () => {
    expect(parseLoginIdentifierRequest({ identifier: 'driver@example.com' }).ok).toBe(false)
    expect(parseLoginIdentifierRequest({ identifier: 'a b' }).ok).toBe(false)
    expect(parseLoginIdentifierRequest({ identifier: "x';--" }).ok).toBe(false)
  })

  it('refuses empty, over-long, non-string, and non-object bodies with 400', () => {
    for (const body of [null, 'text', [], { identifier: '' }, { identifier: 42 }, { identifier: 'a'.repeat(65) }]) {
      const result = parseLoginIdentifierRequest(body)
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.error.status).toBe(400)
        expect(result.error.code).toBe('invalid_request')
      }
    }
  })

  it('ignores extra fields in the body', () => {
    expect(parseLoginIdentifierRequest({ identifier: 'trk-001', email: 'x@y.z', role: 'admin' })).toEqual({
      ok: true,
      identifier: 'trk-001',
    })
  })
})

describe('extractClientIp', () => {
  it('takes the first hop of x-forwarded-for', () => {
    expect(extractClientIp('203.0.113.9, 10.0.0.1')).toBe('203.0.113.9')
  })

  it('falls back to "unknown" when the header is missing, blank, or oversized', () => {
    expect(extractClientIp(null)).toBe('unknown')
    expect(extractClientIp(undefined)).toBe('unknown')
    expect(extractClientIp('  , 10.0.0.1')).toBe('unknown')
    expect(extractClientIp('x'.repeat(65))).toBe('unknown')
  })
})

describe('buildRateLimitBuckets', () => {
  it('builds one IP bucket and one identifier bucket with the configured limits', () => {
    const buckets = buildRateLimitBuckets({ clientIp: '203.0.113.9', identifierDigest: 'abc123' })

    expect(buckets).toEqual([
      {
        bucketKey: 'ip:203.0.113.9',
        windowSeconds: LOGIN_RESOLVER_LIMITS.ip.windowSeconds,
        maxHits: LOGIN_RESOLVER_LIMITS.ip.maxHits,
      },
      {
        bucketKey: 'id:abc123',
        windowSeconds: LOGIN_RESOLVER_LIMITS.identifier.windowSeconds,
        maxHits: LOGIN_RESOLVER_LIMITS.identifier.maxHits,
      },
    ])
  })
})

describe('decideRateLimit', () => {
  it('allows only when every bucket is within its limit', () => {
    expect(decideRateLimit([true, true])).toEqual({ allowed: true })
    expect(decideRateLimit([true, false])).toEqual({ allowed: false })
    expect(decideRateLimit([false, false])).toEqual({ allowed: false })
  })

  it('refuses when there are no buckets at all', () => {
    expect(decideRateLimit([])).toEqual({ allowed: false })
  })
})

describe('buildResolveSuccessBody', () => {
  it('returns the email for a known login ID', () => {
    expect(buildResolveSuccessBody(' Driver@Example.com ')).toEqual({ email: 'driver@example.com' })
  })

  it('returns the same shape with a null email for unknown or empty values', () => {
    expect(buildResolveSuccessBody(null)).toEqual({ email: null })
    expect(buildResolveSuccessBody(undefined)).toEqual({ email: null })
    expect(buildResolveSuccessBody('   ')).toEqual({ email: null })
    expect(Object.keys(buildResolveSuccessBody(null))).toEqual(Object.keys(buildResolveSuccessBody('a@b.c')))
  })
})
