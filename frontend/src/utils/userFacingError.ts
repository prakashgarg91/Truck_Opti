import { logger } from './logger'

export class UserFacingError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UserFacingError'
  }
}

export function toUserFacingErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof UserFacingError) {
    return error.message
  }

  return fallback
}

/**
 * Refusal texts the agency portal's RPCs raise for a caller without access.
 * Read wrappers keep these so pages can show the denied panel instead of a
 * connection error; every other server text is still redacted.
 */
export const PORTAL_DENIAL_MESSAGES: ReadonlySet<string> = new Set([
  'Agency approval is required.',
  'Your access scope does not allow this action.',
  'Sign-in is required.',
])

/** The denial text carried by a Supabase error, or null when it is not a known refusal. */
export function portalDenialMessage(error: unknown): string | null {
  if (!error || typeof error !== 'object' || !('message' in error)) return null
  const message = (error as { message?: unknown }).message
  return typeof message === 'string' && PORTAL_DENIAL_MESSAGES.has(message) ? message : null
}

/**
 * Approved server status codes that may influence the user-facing message for
 * admin/agency portal Edge Function failures. The mapping is finite: any other
 * status, or any unapproved payload/error string, falls back to the caller's
 * context-specific message so provider internals (SQL details, JWTs, HTML
 * error pages, stack traces) can never reach the UI.
 */
export const APPROVED_FUNCTION_STATUS_MESSAGES: Readonly<Record<number, string>> = Object.freeze({
  401: 'Your session has expired. Please sign in again.',
  403: 'You do not have permission to perform this action.',
  409: 'This account cannot be modified from this screen.',
})

function getFunctionResponseStatus(error: unknown): number | null {
  if (!error || typeof error !== 'object' || !('context' in error)) {
    return null
  }

  const response = (error as { context?: unknown }).context

  if (response instanceof Response && Number.isInteger(response.status)) {
    return response.status
  }

  return null
}

/**
 * A portal Edge Function answers a refusal with HTTP 401 (signed out) or 403 (not allowed: agency not
 * approved, or the staff scope may not read it). Maps those two statuses to the known denial messages so
 * a page can show the denied panel; any other failure returns null and keeps the caller's own message.
 */
export function portalDenialFromStatus(error: unknown): string | null {
  const status = getFunctionResponseStatus(error)
  if (status === 401) return 'Sign-in is required.'
  if (status === 403) return 'Your access scope does not allow this action.'
  return null
}

/**
 * Resolves the user-facing message for an Edge Function failure using only the
 * approved typed status codes above. Raw `error.message` values and response
 * payload strings are never trusted; `fallbackMessage` must be a stable,
 * context-specific string supplied by the call site.
 */
export function resolveFunctionUserMessage(error: unknown, fallbackMessage: string): string {
  const status = getFunctionResponseStatus(error)

  if (status !== null && Object.prototype.hasOwnProperty.call(APPROVED_FUNCTION_STATUS_MESSAGES, status)) {
    return APPROVED_FUNCTION_STATUS_MESSAGES[status]
  }

  return fallbackMessage
}

/**
 * Reports bounded internal diagnostics for a failed Edge Function call through
 * the sanitized logging contract: scope, error kind and status only. Never
 * logs raw error messages, response bodies, headers or tokens.
 */
export function reportFunctionFailure(scope: string, error: unknown): void {
  const status = getFunctionResponseStatus(error)
  const kind = error instanceof Error && error.name ? error.name : typeof error

  logger.error(`[portal-api] ${scope}: ${kind}${status !== null ? ` (status ${status})` : ''}`)
}
