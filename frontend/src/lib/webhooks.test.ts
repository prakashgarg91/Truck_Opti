import { createHmac, timingSafeEqual } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  describeDeliveryError,
  describeEvents,
  eventLabel,
  VERIFY_SNIPPET,
  WEBHOOK_EVENT_TYPES,
  webhookUrlProblem,
} from './webhooks'
import {
  WEBHOOK_EVENT_TYPES as SHARED_TYPES,
  mapLimited,
  parseClaim,
  sendDelivery,
  signatureHeader,
  verifySignatureHeader,
  webhookUrlProblem as sharedUrlProblem,
} from '../../../supabase/functions/_shared/webhooks.ts'

const URLS = [
  'https://erp.client.in/hooks?x=1#y',
  'https://ERP.Client.in:443/x',
  'https://erp.client.in./x',
  'https://hooks.xn--h2brj9c.in/x',
  'http://erp.client.in',
  'HTTPS://erp.client.in',
  'https://10.0.0.5/h',
  'https://[::1]/h',
  'https://a:b@erp.client.in',
  'https://erp.client.in:8443/h',
  'https://erp.client.in:/h',
  'https://localhost',
  'https://api.localhost',
  'https://db.internal',
  'https://box.home.arpa',
  'https://intranet',
  'https://-bad.client.in',
  'https://erp client.in',
  'https://erp.client.in\\x',
  'https://',
  '',
  'https://erp.client.in/' + 'a'.repeat(500),
]

describe('webhook URL rules', () => {
  it('the screen copy and the sender copy agree on every case', () => {
    for (const url of URLS) expect(webhookUrlProblem(url), url).toBe(sharedUrlProblem(url))
    expect([...WEBHOOK_EVENT_TYPES]).toEqual([...SHARED_TYPES])
  })

  it('gives the expected reasons', () => {
    expect(webhookUrlProblem('https://erp.client.in/hooks')).toBeNull()
    expect(webhookUrlProblem('https://ERP.Client.in:443/x')).toBeNull()
    expect(webhookUrlProblem('http://erp.client.in')).toBe('url_not_https')
    expect(webhookUrlProblem('https://169.254.169.254/latest')).toBe('url_ip_address')
    expect(webhookUrlProblem('https://a:b@erp.client.in')).toBe('url_has_credentials')
    expect(webhookUrlProblem('https://erp.client.in:8443/h')).toBe('url_port')
    expect(webhookUrlProblem('https://localhost')).toBe('url_private_host')
    expect(webhookUrlProblem('https://intranet')).toBe('url_invalid')
    expect(webhookUrlProblem(undefined)).toBe('url_required')
  })
})

describe('labels', () => {
  it('describes events and errors in plain words', () => {
    expect(describeEvents([...WEBHOOK_EVENT_TYPES])).toBe('All LR changes')
    expect(describeEvents(['consignment.delivered', 'consignment.created'])).toBe('LR created, Delivered')
    expect(eventLabel('ping')).toBe('Test')
    expect(describeDeliveryError('HTTP 503', 503)).toBe('Answered 503')
    expect(describeDeliveryError('timeout', null)).toBe('No answer within 10 seconds')
    expect(describeDeliveryError(null, 200)).toBeNull()
    expect(describeDeliveryError('<script>', null)).toBe('Failed')
  })
})

describe('signing', () => {
  const secret = 'whsec_' + 'b'.repeat(64)
  const body = JSON.stringify({ id: 'e1', type: 'consignment.delivered' })

  it('matches HMAC-SHA256 over "t.body" and verifies within 5 minutes only', async () => {
    const header = await signatureHeader(secret, 1_800_000_000.7, body)
    const expected = createHmac('sha256', secret).update(`1800000000.${body}`).digest('hex')
    expect(header).toBe(`t=1800000000,v1=${expected}`)
    expect(await verifySignatureHeader(secret, header, body, 1_800_000_100)).toEqual({ ok: true })
    expect(await verifySignatureHeader(secret, header, body, 1_800_000_301)).toEqual({ ok: false, reason: 'too_old' })
    expect(await verifySignatureHeader(secret, header, body + ' ', 1_800_000_000)).toEqual({ ok: false, reason: 'mismatch' })
    expect(await verifySignatureHeader('whsec_other', header, body, 1_800_000_000)).toEqual({ ok: false, reason: 'mismatch' })
    expect(await verifySignatureHeader(secret, 'v1=zz', body, 1_800_000_000)).toEqual({ ok: false, reason: 'malformed' })
  })

  it('the Node snippet shown to receivers accepts a real signature and refuses a changed body', async () => {
    const run = new Function('require', `${VERIFY_SNIPPET}\nreturn verifyTruckOpti`)
    const verify = run((name: string) => (name === 'crypto' ? { createHmac, timingSafeEqual } : null)) as (
      b: string,
      h: string,
      s: string
    ) => boolean
    const header = await signatureHeader(secret, Date.now() / 1000, body)
    expect(verify(body, header, secret)).toBe(true)
    expect(verify(body + 'x', header, secret)).toBe(false)
    expect(verify(body, header.replace(/t=\d+/, 't=1000'), secret)).toBe(false)
  })
})

describe('sender helpers', () => {
  const delivery = {
    deliveryId: 'd1',
    attempt: 1,
    eventType: 'consignment.delivered',
    payload: { id: 'e1' },
    url: 'https://erp.client.in/h',
    secret: 'whsec_' + 'c'.repeat(64),
  }

  it('parseClaim keeps only well-formed rows', () => {
    const rows = parseClaim({
      ok: true,
      deliveries: [
        { delivery_id: 'd1', attempt: 1, event_type: 'ping', payload: {}, url: 'https://a.in', secret: 's' },
        { delivery_id: 'd2', attempt: 1.5, event_type: 'ping', payload: {}, url: 'https://a.in', secret: 's' },
        { delivery_id: 'd3', attempt: 1, event_type: 'ping', payload: [], url: 'https://a.in', secret: 's' },
      ],
    })
    expect(rows?.map((r) => r.deliveryId)).toEqual(['d1'])
    expect(parseClaim({ ok: false })).toBeNull()
  })

  it('a slow receiver times out and is recorded as a timeout', async () => {
    const fetchImpl = (_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
      })
    expect(await sendDelivery(fetchImpl, delivery, 1_800_000_000, 30)).toEqual({ ok: false, statusCode: null, error: 'timeout' })
  })

  it('mapLimited never runs more than the limit at once and keeps order', async () => {
    let running = 0
    let peak = 0
    const out = await mapLimited([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      running += 1
      peak = Math.max(peak, running)
      await new Promise((r) => setTimeout(r, 1))
      running -= 1
      return n * 2
    })
    expect(out).toEqual([2, 4, 6, 8, 10, 12, 14])
    expect(peak).toBeLessThanOrEqual(3)
    expect(await mapLimited([], 3, async () => 1)).toEqual([])
  })
})
