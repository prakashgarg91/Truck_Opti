import { describe, expect, it, vi } from 'vitest'
import type { GeoPoint } from './distance'
import {
  MAX_ROAD_COORDINATES,
  createRoadProvider,
  roadProviderFromEnv,
  validateRoutingBaseUrl,
} from './roadProvider'

// All network access is mocked. No test sends a real request.

const BASE = 'https://routing.example.com/osrm'
const MUMBAI: GeoPoint = { lat: 19.076, lng: 72.8777 }
const PUNE: GeoPoint = { lat: 18.5204, lng: 73.8567 }
const DELHI: GeoPoint = { lat: 28.6139, lng: 77.209 }

const okBody = {
  code: 'Ok',
  distances: [
    [0, 1000000, 100000],
    [1000000, 0, 50000],
    [100000, 50000, 0],
  ],
  durations: [
    [0, 72000, 7200],
    [72000, 0, 3600],
    [7200, 3600, 0],
  ],
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

/** A valid n x n table in OSRM shape. Every off-diagonal cell is 1000 m and 100 s. */
function gridBody(n: number) {
  const row = (i: number) => Array.from({ length: n }, (_, j) => (i === j ? 0 : 1000))
  const durRow = (i: number) => Array.from({ length: n }, (_, j) => (i === j ? 0 : 100))
  return {
    code: 'Ok',
    distances: Array.from({ length: n }, (_, i) => row(i)),
    durations: Array.from({ length: n }, (_, i) => durRow(i)),
  }
}

describe('validateRoutingBaseUrl', () => {
  it('treats an unset or blank value as not configured', () => {
    expect(validateRoutingBaseUrl(undefined)).toEqual({ ok: false, reason: 'not-configured' })
    expect(validateRoutingBaseUrl(null)).toEqual({ ok: false, reason: 'not-configured' })
    expect(validateRoutingBaseUrl('')).toEqual({ ok: false, reason: 'not-configured' })
    expect(validateRoutingBaseUrl('   ')).toEqual({ ok: false, reason: 'not-configured' })
  })

  it('accepts https and strips a trailing slash', () => {
    expect(validateRoutingBaseUrl('https://routing.example.com/osrm/')).toEqual({
      ok: true,
      baseUrl: 'https://routing.example.com/osrm',
    })
    expect(validateRoutingBaseUrl('https://routing.example.com')).toEqual({
      ok: true,
      baseUrl: 'https://routing.example.com',
    })
  })

  it('accepts http only for localhost', () => {
    expect(validateRoutingBaseUrl('http://localhost:5000')).toEqual({ ok: true, baseUrl: 'http://localhost:5000' })
    expect(validateRoutingBaseUrl('http://routing.example.com')).toEqual({ ok: false, reason: 'invalid-url' })
    expect(validateRoutingBaseUrl('http://127.0.0.1:5000')).toEqual({ ok: false, reason: 'invalid-url' })
    expect(validateRoutingBaseUrl('http://localhost.example.com')).toEqual({ ok: false, reason: 'invalid-url' })
  })

  it('rejects other schemes, malformed text, credentials, query strings and fragments', () => {
    for (const raw of [
      'ftp://routing.example.com',
      'not a url',
      'https://user:pass@routing.example.com',
      'https://routing.example.com/?key=1',
      'https://routing.example.com/#frag',
    ]) {
      expect(validateRoutingBaseUrl(raw)).toEqual({ ok: false, reason: 'invalid-url' })
    }
  })

  it('creates no provider from the environment when the variable is unset or invalid', () => {
    expect(roadProviderFromEnv(undefined)).toBeNull()
    expect(roadProviderFromEnv('http://routing.example.com')).toBeNull()
    expect(roadProviderFromEnv('https://routing.example.com')).not.toBeNull()
  })
})

describe('createRoadProvider: success', () => {
  it('returns a km and hours matrix from one table request that carries only coordinates', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(okBody))
    const provider = createRoadProvider(BASE, { fetchImpl })

    const result = await provider.matrix([MUMBAI, PUNE, DELHI])

    expect(result).toEqual({
      ok: true,
      source: 'road',
      matrix: {
        km: [
          [0, 1000, 100],
          [1000, 0, 50],
          [100, 50, 0],
        ],
        hours: [
          [0, 20, 2],
          [20, 0, 1],
          [2, 1, 0],
        ],
      },
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(
      `${BASE}/table/v1/driving/72.8777,19.076;73.8567,18.5204;77.209,28.6139?annotations=distance,duration`
    )
    expect(init.method).toBe('GET')
    expect(init.body).toBeUndefined()
    expect(init.credentials).toBe('omit')
    expect(init.referrerPolicy).toBe('no-referrer')
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })

  it('accepts exactly MAX_ROAD_COORDINATES points', async () => {
    const points = Array.from({ length: MAX_ROAD_COORDINATES }, (_, i) => ({ lat: 10 + i * 0.1, lng: 75 }))
    const fetchImpl = vi.fn(async () => jsonResponse(gridBody(MAX_ROAD_COORDINATES)))
    const result = await createRoadProvider(BASE, { fetchImpl }).matrix(points)
    expect(result.ok).toBe(true)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('serves a repeat request for the same coordinates from the cache', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(okBody))
    const provider = createRoadProvider(BASE, { fetchImpl })

    const first = await provider.matrix([MUMBAI, PUNE, DELHI])
    const second = await provider.matrix([MUMBAI, PUNE, DELHI])

    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(second).toEqual(first)
  })

  it('caches per coordinate set, so a different set sends a new request', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(okBody))
    const provider = createRoadProvider(BASE, { fetchImpl })

    await provider.matrix([MUMBAI, PUNE, DELHI])
    await provider.matrix([MUMBAI, DELHI, PUNE])

    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('does not cache failures, so a later call can succeed', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({}, 503))
      .mockResolvedValueOnce(jsonResponse(okBody))
    const provider = createRoadProvider(BASE, { fetchImpl })

    expect(await provider.matrix([MUMBAI, PUNE, DELHI])).toEqual({ ok: false, reason: 'http-error' })
    expect((await provider.matrix([MUMBAI, PUNE, DELHI])).ok).toBe(true)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })
})

describe('createRoadProvider: failures map to typed reasons', () => {
  it('refuses more than MAX_ROAD_COORDINATES points without sending a request', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(okBody))
    const points = Array.from({ length: MAX_ROAD_COORDINATES + 1 }, (_, i) => ({ lat: 10 + i * 0.1, lng: 75 }))

    expect(await createRoadProvider(BASE, { fetchImpl }).matrix(points)).toEqual({
      ok: false,
      reason: 'too-many-coordinates',
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('refuses fewer than two points and invalid coordinates without sending a request', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(okBody))
    const provider = createRoadProvider(BASE, { fetchImpl })

    expect(await provider.matrix([MUMBAI])).toEqual({ ok: false, reason: 'too-few-points' })
    expect(await provider.matrix([MUMBAI, { lat: Number.NaN, lng: 72 }])).toEqual({
      ok: false,
      reason: 'invalid-coordinates',
    })
    expect(await provider.matrix([MUMBAI, { lat: 91, lng: 72 }])).toEqual({
      ok: false,
      reason: 'invalid-coordinates',
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('aborts a request that takes longer than the timeout and reports timeout', async () => {
    const fetchImpl = (_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
      })
    const provider = createRoadProvider(BASE, { fetchImpl, timeoutMs: 10 })

    expect(await provider.matrix([MUMBAI, PUNE, DELHI])).toEqual({ ok: false, reason: 'timeout' })
  })

  it('reports a 5xx response as http-error', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ code: 'Internal' }, 503))
    expect(await createRoadProvider(BASE, { fetchImpl }).matrix([MUMBAI, PUNE])).toEqual({
      ok: false,
      reason: 'http-error',
    })
  })

  it('reports a body that is not JSON as malformed-response', async () => {
    const fetchImpl = vi.fn(async () => new Response('<html>gateway</html>', { status: 200 }))
    expect(await createRoadProvider(BASE, { fetchImpl }).matrix([MUMBAI, PUNE])).toEqual({
      ok: false,
      reason: 'malformed-response',
    })
  })

  it('reports a wrong code or wrong shape as malformed-response', async () => {
    const bodies: unknown[] = [
      null,
      { code: 'NoRoute', distances: okBody.distances, durations: okBody.durations },
      { code: 'Ok', distances: [[0, 1]], durations: okBody.durations },
      { code: 'Ok', distances: [[0, 1000], [1000]], durations: [[0, 100], [100, 0]] },
      { code: 'Ok', distances: [['0', 1000], [1000, 0]], durations: [[0, 100], [100, 0]] },
      { code: 'Ok', distances: [[0, -5], [5, 0]], durations: [[0, 100], [100, 0]] },
      { code: 'Ok', distances: [[0, 1000], [1000, 0]] },
    ]
    for (const body of bodies) {
      const fetchImpl = vi.fn(async () => jsonResponse(body))
      expect(await createRoadProvider(BASE, { fetchImpl }).matrix([MUMBAI, PUNE])).toEqual({
        ok: false,
        reason: 'malformed-response',
      })
    }
  })

  it('reports a null cell (no route between two points) as unreachable', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ code: 'Ok', distances: [[0, null], [null, 0]], durations: [[0, 100], [100, 0]] })
    )
    expect(await createRoadProvider(BASE, { fetchImpl }).matrix([MUMBAI, PUNE])).toEqual({
      ok: false,
      reason: 'unreachable',
    })
  })

  it('reports a rejected fetch (no connection) as network', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    })
    expect(await createRoadProvider(BASE, { fetchImpl }).matrix([MUMBAI, PUNE])).toEqual({
      ok: false,
      reason: 'network',
    })
  })
})
