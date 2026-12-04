// Pure helpers for the admin support-access screen. The server (admin_location_access_grant) is the
// authority on the 60-minute window and the reason rules; these mirror them so the form can explain a
// problem before a round trip. Keep the limits in step with the migration (20261205040000).

export const SUPPORT_ACCESS_WINDOW_MINUTES = 60
export const SUPPORT_REASON_MAX = 500

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isJobId(value: string): boolean {
  return UUID_PATTERN.test(value.trim())
}

export type ReasonCheck = { ok: true; value: string } | { ok: false; error: string }

/** A reason is required: 1 to 500 characters after trimming. */
export function validateSupportReason(raw: string): ReasonCheck {
  const value = raw.trim()
  if (value.length === 0) {
    return { ok: false, error: 'Enter why you need access to this job.' }
  }
  if (value.length > SUPPORT_REASON_MAX) {
    return { ok: false, error: `The reason must be ${SUPPORT_REASON_MAX} characters or fewer.` }
  }
  return { ok: true, value }
}

export type GrantState = 'active' | 'expired'

/** A grant is active until its expires_at instant. The server has already capped the window at 60 minutes. */
export function grantState(expiresAt: string, nowMs: number): GrantState {
  const expires = Date.parse(expiresAt)
  return Number.isNaN(expires) || expires <= nowMs ? 'expired' : 'active'
}

/** Whole minutes left, rounded up, never negative. */
export function minutesRemaining(expiresAt: string, nowMs: number): number {
  const expires = Date.parse(expiresAt)
  if (Number.isNaN(expires) || expires <= nowMs) return 0
  return Math.ceil((expires - nowMs) / 60_000)
}
