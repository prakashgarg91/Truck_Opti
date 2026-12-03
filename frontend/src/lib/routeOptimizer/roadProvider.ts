/**
 * Optional road distances from a routing server that the owner runs (OSRM-compatible).
 *
 * Off by default. The provider is created only when the build sets VITE_ROUTING_BASE_URL. There is
 * no default server, and a public demo server is never used: public OSRM demo servers have a usage
 * policy that forbids production traffic, and sending route stops to a third party would expose
 * customer delivery locations. See docs/ROAD-ROUTING.md.
 *
 * What leaves the browser: only coordinates of the start and the located stops (city centres from
 * distance.ts or PIN code area centres from pincodes.ts, never a street address), in the URL path, plus the fixed query
 * `annotations=distance,duration`. No cookies, no referrer, no headers, no body.
 *
 * Every failure becomes a typed result. Callers fall back silently to the straight-line estimate.
 * Successful matrices are cached in memory for the life of the provider (the page session).
 */

import type { GeoPoint, RoadMatrix } from './distance'

/** Largest number of coordinates (start plus stops) sent in one table request. */
export const MAX_ROAD_COORDINATES = 25

/** Abort the request after this many milliseconds. */
export const ROAD_REQUEST_TIMEOUT_MS = 8000

/** Maximum number of coordinate sets kept in the session cache. The oldest entry is dropped first. */
const CACHE_LIMIT = 50

/** Hosts that may use plain http. Everything else must use https. */
const PLAIN_HTTP_HOSTS: ReadonlySet<string> = new Set(['localhost'])

export type RoutingUrlFailure = 'not-configured' | 'invalid-url'

export type RoadFailureReason =
  | 'too-few-points'
  | 'too-many-coordinates'
  | 'invalid-coordinates'
  | 'timeout'
  | 'network'
  | 'http-error'
  | 'malformed-response'
  | 'unreachable'

export type RoadMatrixResult =
  | { readonly ok: true; readonly source: 'road'; readonly matrix: RoadMatrix }
  | { readonly ok: false; readonly reason: RoadFailureReason }

export interface RoadProvider {
  /** Road km and hours between every pair of `points`. Index 0 is conventionally the start. */
  matrix(points: readonly GeoPoint[]): Promise<RoadMatrixResult>
}

export interface RoadProviderOptions {
  /** Injected in tests. Defaults to the global fetch, read at call time. */
  readonly fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>
  readonly timeoutMs?: number
}

export type RoutingUrlCheck =
  | { readonly ok: true; readonly baseUrl: string }
  | { readonly ok: false; readonly reason: RoutingUrlFailure }

/**
 * Validates the configured routing base URL. Requires https, except http for localhost. Rejects
 * credentials, query strings and fragments, so nothing else can ride along in the request.
 * Returns the origin and path with any trailing slash removed.
 */
export function validateRoutingBaseUrl(raw: string | null | undefined): RoutingUrlCheck {
  if (typeof raw !== 'string' || raw.trim() === '') return { ok: false, reason: 'not-configured' }

  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return { ok: false, reason: 'invalid-url' }
  }

  const schemeAllowed =
    url.protocol === 'https:' || (url.protocol === 'http:' && PLAIN_HTTP_HOSTS.has(url.hostname))
  if (!schemeAllowed) return { ok: false, reason: 'invalid-url' }
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    return { ok: false, reason: 'invalid-url' }
  }

  return { ok: true, baseUrl: `${url.origin}${url.pathname.replace(/\/+$/, '')}` }
}

/** Creates the provider from the build variable, or null when VITE_ROUTING_BASE_URL is unset or invalid. */
export function roadProviderFromEnv(
  raw: string | null | undefined = import.meta.env.VITE_ROUTING_BASE_URL
): RoadProvider | null {
  const check = validateRoutingBaseUrl(raw)
  return check.ok ? createRoadProvider(check.baseUrl) : null
}

function fail(reason: RoadFailureReason): RoadMatrixResult {
  return { ok: false, reason }
}

function isValidPoint(p: GeoPoint): boolean {
  return Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180
}

type Grid = { readonly ok: true; readonly rows: number[][] } | { readonly ok: false; readonly reason: 'malformed-response' | 'unreachable' }

/** Reads an n x n grid of non-negative numbers. OSRM returns null for a pair it cannot route. */
function readGrid(value: unknown, n: number, divisor: number): Grid {
  if (!Array.isArray(value) || value.length !== n) return { ok: false, reason: 'malformed-response' }
  const rows: number[][] = []
  for (const row of value) {
    if (!Array.isArray(row) || row.length !== n) return { ok: false, reason: 'malformed-response' }
    const out: number[] = []
    for (const cell of row) {
      if (cell === null) return { ok: false, reason: 'unreachable' }
      if (typeof cell !== 'number' || !Number.isFinite(cell) || cell < 0) {
        return { ok: false, reason: 'malformed-response' }
      }
      out.push(cell / divisor)
    }
    rows.push(out)
  }
  return { ok: true, rows }
}

/** Parses an OSRM table response. distances are metres, durations are seconds. */
function parseTable(body: unknown, n: number): RoadMatrixResult {
  if (typeof body !== 'object' || body === null) return fail('malformed-response')
  const record = body as Record<string, unknown>
  if (record.code !== 'Ok') return fail('malformed-response')

  const km = readGrid(record.distances, n, 1000)
  if (!km.ok) return fail(km.reason)
  const hours = readGrid(record.durations, n, 3600)
  if (!hours.ok) return fail(hours.reason)

  return { ok: true, source: 'road', matrix: { km: km.rows, hours: hours.rows } }
}

/**
 * Creates a provider for a base URL that has already passed validateRoutingBaseUrl. The provider
 * never throws: every outcome is a RoadMatrixResult.
 */
export function createRoadProvider(baseUrl: string, options: RoadProviderOptions = {}): RoadProvider {
  const doFetch = options.fetchImpl ?? ((input: string, init?: RequestInit) => fetch(input, init))
  const timeoutMs = options.timeoutMs ?? ROAD_REQUEST_TIMEOUT_MS
  const cache = new Map<string, RoadMatrix>()

  const requestTable = async (coords: readonly string[], n: number): Promise<RoadMatrixResult> => {
    const url = `${baseUrl}/table/v1/driving/${coords.join(';')}?annotations=distance,duration`
    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)

    try {
      const response = await doFetch(url, {
        method: 'GET',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal: controller.signal,
      })
      if (!response.ok) return fail('http-error')
      let body: unknown
      try {
        body = await response.json()
      } catch {
        return fail(timedOut ? 'timeout' : 'malformed-response')
      }
      return parseTable(body, n)
    } catch {
      return fail(timedOut ? 'timeout' : 'network')
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    async matrix(points) {
      if (points.length < 2) return fail('too-few-points')
      if (points.length > MAX_ROAD_COORDINATES) return fail('too-many-coordinates')
      if (!points.every(isValidPoint)) return fail('invalid-coordinates')

      const coords = points.map((p) => `${p.lng},${p.lat}`)
      const key = coords.join(';')
      const cached = cache.get(key)
      if (cached) return { ok: true, source: 'road', matrix: cached }

      const result = await requestTable(coords, points.length)
      if (result.ok) {
        if (cache.size >= CACHE_LIMIT) {
          const oldest = cache.keys().next().value
          if (oldest !== undefined) cache.delete(oldest)
        }
        cache.set(key, result.matrix)
      }
      return result
    },
  }
}
