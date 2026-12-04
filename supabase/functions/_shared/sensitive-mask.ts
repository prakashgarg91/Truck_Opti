/**
 * P1-5 — masking for sensitive identity and bank fields returned by admin edge functions.
 *
 * Admins see these fields masked by default (last 4 characters, e.g. "••••1234").
 * A full value is only available through the audited admin_reveal_sensitive_field() RPC.
 * Pure module: runs under Node (type stripping) and Deno alike.
 */

export const DRIVER_SENSITIVE_FIELDS = ['bank_account', 'ifsc_code', 'upi_id', 'pan_number', 'license_number'] as const

export const AGENCY_SENSITIVE_FIELDS = ['bank_account', 'ifsc_code', 'pan_number'] as const

export const MASK_PREFIX = '••••'

/** Values this short are fully hidden, so the mask never reveals the whole value. */
const MIN_LENGTH_FOR_TAIL = 5

/**
 * Returns the masked form of a sensitive value, or null when the value is empty.
 * Non-string values are treated as absent (the database columns are text).
 */
export function maskSensitiveValue(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }

  const trimmed = value.trim()

  if (trimmed.length === 0) {
    return null
  }

  if (trimmed.length < MIN_LENGTH_FOR_TAIL) {
    return MASK_PREFIX
  }

  return `${MASK_PREFIX}${trimmed.slice(-4)}`
}

/** Returns a copy of the row with the listed fields masked. Every other field is kept as-is. */
export function maskSensitiveRow<T extends object>(row: T, fields: readonly string[]): T {
  const copy: Record<string, unknown> = { ...(row as Record<string, unknown>) }

  for (const field of fields) {
    if (field in copy) {
      copy[field] = maskSensitiveValue(copy[field])
    }
  }

  return copy as T
}

export function maskDriverRow<T extends object>(row: T): T {
  return maskSensitiveRow(row, DRIVER_SENSITIVE_FIELDS)
}

export function maskAgencyRow<T extends object>(row: T): T {
  return maskSensitiveRow(row, AGENCY_SENSITIVE_FIELDS)
}
