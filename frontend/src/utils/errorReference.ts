/**
 * A short, human-readable reference for an error caught by the ErrorBoundary.
 * Shown to users in production so a screenshot of the error screen is enough
 * to trace the failure (no stack, no data, capped length).
 */
export function errorReference(error: unknown, path?: string): string {
  const name = error instanceof Error && error.name ? error.name : 'Error'
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  const message = raw.replace(/\s+/g, ' ').trim().slice(0, 140)
  const where = path ? ` @ ${path}` : ''
  return `${name}${message ? `: ${message}` : ''}${where}`
}
