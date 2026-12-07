import { createHmac, timingSafeEqual } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  webhookDispatchEnabled,
  describeDeliveryError,
  describeEvents,
  eventLabel,
  VERIFY_SNIPPET,
  WEBHOOK_EVENT_TYPES,
  webhookUrlProblem,
} from './webhooks'
import {
  WEBHOOK_EVENT_TYPES as SHARED_TYPES,
  hostAddressProblem,
  isPublicAddress,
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

  const publicDns = async () => ['93.184.216.34']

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
    expect(await sendDelivery(fetchImpl, publicDns, delivery, 1_800_000_000, 30)).toEqual({ ok: false, statusCode: null, error: 'timeout' })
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

  it('isPublicAddress refuses private, local and special addresses, including IPv4 inside IPv6', () => {
    const refused = [
      '0.0.0.0', '10.0.0.1', '127.0.0.1', '100.64.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255',
      '192.168.1.1', '192.0.2.5', '198.18.0.1', '198.51.100.7', '203.0.113.9', '224.0.0.1', '255.255.255.255',
      '::', '::1', '[::1]', '::ffff:10.0.0.1', '::ffff:127.0.0.1', '::ffff:a9fe:a9fe', '::10.0.0.1',
      '64:ff9b::10.0.0.1', '64:ff9b::a00:1', 'fc00::1', 'fd12:3456::1', 'fe80::1%eth0', 'ff02::1', '2001:db8::1',
      '2002:a00:1::1', '2001:0:4136:e378::1', '100::1', 'not-an-ip', '1.2.3', '1.2.3.256', '1::2::3', '1:2:3:4:5:6:7:8:9',
    ]
    for (const ip of refused) expect(isPublicAddress(ip), ip).toBe(false)
    const allowed = [
      '93.184.216.34', '8.8.8.8', '172.32.0.1', '100.128.0.1', '::ffff:93.184.216.34', '::ffff:5db8:d822',
      '64:ff9b::808:808', '2002:5db8:d822::1', '2606:2800:220:1:248:1893:25c8:1946', '2001:4860:4860::8888',
      '1:2:3:4:5:6:7:8',
    ]
    for (const ip of allowed) expect(isPublicAddress(ip), ip).toBe(true)
  })

  it('hostAddressProblem refuses a host unless every address is public', async () => {
    const url = 'https://erp.client.in/h'
    expect(await hostAddressProblem(async () => ['93.184.216.34'], url)).toBeNull()
    expect(await hostAddressProblem(async () => ['93.184.216.34', '10.0.0.2'], url)).toBe('private_address')
    expect(await hostAddressProblem(async () => [], url)).toBe('dns_failed')
    expect(await hostAddressProblem(async () => { throw new Error('NXDOMAIN') }, url)).toBe('dns_failed')
    // an IP literal is judged directly, without asking DNS
    expect(await hostAddressProblem(async () => { throw new Error('unused') }, 'https://[::1]/h')).toBe('private_address')
  })

  it('sendDelivery never fetches a host that resolves to a private address', async () => {
    let fetched = 0
    const fetchImpl = async () => { fetched += 1; return new Response('ok') }
    expect(await sendDelivery(fetchImpl, async () => ['127.0.0.1'], delivery, 1_800_000_000)).toEqual({
      ok: false, statusCode: null, error: 'private_address',
    })
    expect(await sendDelivery(fetchImpl, async () => [], delivery, 1_800_000_000)).toEqual({
      ok: false, statusCode: null, error: 'dns_failed',
    })
    expect(fetched).toBe(0)
    expect((await sendDelivery(fetchImpl, publicDns, delivery, 1_800_000_000)).ok).toBe(true)
  })

  it('names the address errors in plain words', () => {
    expect(describeDeliveryError('private_address', null)).toBe('The address points to a private network')
    expect(describeDeliveryError('dns_failed', null)).toBe('The host name could not be found')
  })
})

describe('webhookDispatchEnabled (MONEY-20)', () => {
  it('is on only when the platform flag is exactly "true"', () => {
    expect(webhookDispatchEnabled('true')).toBe(true)
    expect(webhookDispatchEnabled(undefined)).toBe(false)
    expect(webhookDispatchEnabled('')).toBe(false)
    expect(webhookDispatchEnabled('false')).toBe(false)
    expect(webhookDispatchEnabled('TRUE ')).toBe(false)
  })
})
