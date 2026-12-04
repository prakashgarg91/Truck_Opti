import { describe, expect, it } from 'vitest'
import {
  SUPPORT_ACCESS_WINDOW_MINUTES,
  SUPPORT_REASON_MAX,
  grantState,
  isJobId,
  minutesRemaining,
  validateSupportReason,
} from './supportAccess'

const NOW = Date.parse('2026-12-04T10:00:00Z')

describe('support access constants', () => {
  it('match the server window (60 minutes) and reason limit (500 characters)', () => {
    expect(SUPPORT_ACCESS_WINDOW_MINUTES).toBe(60)
    expect(SUPPORT_REASON_MAX).toBe(500)
  })
})

describe('isJobId', () => {
  it('accepts a UUID, with surrounding spaces and any letter case', () => {
    expect(isJobId('3f2a9c1e-0b7d-4e8a-9c31-7d2b5a6e8f10')).toBe(true)
    expect(isJobId('  3F2A9C1E-0B7D-4E8A-9C31-7D2B5A6E8F10  ')).toBe(true)
  })

  it('rejects an empty value, a consignment number and a UUID with a bad group', () => {
    expect(isJobId('')).toBe(false)
    expect(isJobId('LR-2026-0042')).toBe(false)
    expect(isJobId('3f2a9c1e-0b7d-4e8a-9c31-7d2b5a6e8f1')).toBe(false)
    expect(isJobId('3f2a9c1e-0b7d-4e8a-9c31-7d2b5a6e8f10; drop')).toBe(false)
  })
})

describe('validateSupportReason', () => {
  it('refuses an empty or whitespace-only reason', () => {
    expect(validateSupportReason('')).toEqual({ ok: false, error: 'Enter why you need access to this job.' })
    expect(validateSupportReason('   ').ok).toBe(false)
  })

  it('returns the trimmed reason when it is between 1 and 500 characters', () => {
    expect(validateSupportReason('  Driver reports GPS drift  ')).toEqual({ ok: true, value: 'Driver reports GPS drift' })
    const max = 'x'.repeat(SUPPORT_REASON_MAX)
    expect(validateSupportReason(max)).toEqual({ ok: true, value: max })
  })

  it('refuses a reason longer than 500 characters', () => {
    const check = validateSupportReason('x'.repeat(SUPPORT_REASON_MAX + 1))
    expect(check).toEqual({ ok: false, error: 'The reason must be 500 characters or fewer.' })
  })
})

describe('grantState', () => {
  it('is active before expires_at and expired at or after it', () => {
    expect(grantState('2026-12-04T10:30:00Z', NOW)).toBe('active')
    expect(grantState('2026-12-04T10:00:00Z', NOW)).toBe('expired')
    expect(grantState('2026-12-04T09:00:00Z', NOW)).toBe('expired')
  })

  it('treats an unreadable timestamp as expired, never as active', () => {
    expect(grantState('not-a-date', NOW)).toBe('expired')
  })
})

describe('minutesRemaining', () => {
  it('rounds up to whole minutes', () => {
    expect(minutesRemaining('2026-12-04T10:00:30Z', NOW)).toBe(1)
    expect(minutesRemaining('2026-12-04T10:45:00Z', NOW)).toBe(45)
  })

  it('is zero once the grant has expired, never negative', () => {
    expect(minutesRemaining('2026-12-04T10:00:00Z', NOW)).toBe(0)
    expect(minutesRemaining('2026-12-04T08:00:00Z', NOW)).toBe(0)
    expect(minutesRemaining('not-a-date', NOW)).toBe(0)
  })
})
