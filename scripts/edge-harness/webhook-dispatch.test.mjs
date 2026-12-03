import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { loadFunction } from './run.mjs'

const SECRET = 'd'.repeat(40)
const ENV = { SUPABASE_URL: 'http://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service-key', WEBHOOK_DISPATCH_SECRET: SECRET }
const URL_ = 'http://edge.test/webhook-dispatch'
const EP_SECRET = 'whsec_' + 'a'.repeat(64)

const h = await loadFunction('webhook-dispatch')

const delivery = (over = {}) => ({
  delivery_id: 'del-1',
  attempt: 1,
  event_type: 'consignment.delivered',
  payload: { id: 'evt-1', type: 'consignment.delivered', data: { gr_number: 'AGY/2026-27/000001' } },
  url: 'https://erp.client.in/hooks',
  secret: EP_SECRET,
  ...over,
})
const claimWith = (rows) => h.fake.onRpc('webhook_deliveries_claim', () => ({ data: { ok: true, deliveries: rows }, error: null }))
const recordOk = () =>
  h.fake.onRpc('webhook_delivery_record', (args) => ({ data: { ok: true, status: args.p_ok ? 'delivered' : 'retrying' }, error: null }))
const post = (auth = `Bearer ${SECRET}`) => h.call(URL_, { method: 'POST', headers: auth ? { authorization: auth } : {} })

beforeEach(() => h.reset({ env: ENV, fetch: async () => new Response('ok', { status: 200 }) }))

test('only POST, and only with the dispatch secret', async () => {
  assert.equal((await h.call(URL_, { method: 'GET' })).status, 405)
  assert.equal((await post(null)).status, 401)
  assert.equal((await post('Bearer wrong')).status, 401)
  assert.equal(h.fake.rpcCalls().length, 0)
})

test('a missing or short dispatch secret is not configured, never open', async () => {
  h.reset({ env: { ...ENV, WEBHOOK_DISPATCH_SECRET: 'short' } })
  const res = await post('Bearer short')
  assert.equal(res.status, 500)
  assert.deepEqual(await res.json(), { ok: false, error: 'not_configured' })
  assert.equal(h.fake.rpcCalls().length, 0)
})

test('signs the exact body, sends the event headers and records success', async () => {
  claimWith([delivery()])
  recordOk()
  const res = await post()
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { ok: true, claimed: 1, delivered: 1, retrying: 0, failed: 0, unrecorded: 0 })
  const [call] = h.fetchCalls
  assert.equal(call.url, 'https://erp.client.in/hooks')
  assert.equal(call.init.method, 'POST')
  assert.equal(call.init.redirect, 'manual')
  const headers = call.init.headers
  assert.equal(headers['TruckOpti-Event'], 'consignment.delivered')
  assert.equal(headers['TruckOpti-Delivery'], 'del-1')
  const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(headers['TruckOpti-Signature'])
  assert.ok(m, headers['TruckOpti-Signature'])
  const expected = createHmac('sha256', EP_SECRET).update(`${m[1]}.${call.init.body}`).digest('hex')
  assert.equal(m[2], expected)
  assert.deepEqual(JSON.parse(call.init.body), delivery().payload)
  const [rec] = h.fake.rpcCalls('webhook_delivery_record')
  assert.deepEqual(rec.args, { p_delivery_id: 'del-1', p_attempt: 1, p_ok: true, p_status_code: 200, p_error: null })
  assert.deepEqual(h.fake.rpcCalls('webhook_deliveries_claim')[0].args, { p_limit: 25, p_lease_seconds: 60 })
})

test('non-2xx, redirects, timeouts and network errors are recorded as failures', async () => {
  const cases = [
    [async () => new Response('no', { status: 500 }), 500, 'HTTP 500'],
    [async () => new Response(null, { status: 302, headers: { location: 'http://10.0.0.1/' } }), 302, 'redirect_not_followed'],
    [async () => { throw new TypeError('connect refused') }, null, 'connection_failed'],
  ]
  for (const [fetchImpl, code, error] of cases) {
    h.reset({ env: ENV, fetch: fetchImpl })
    claimWith([delivery()])
    recordOk()
    const res = await post()
    assert.equal(res.status, 200)
    const [rec] = h.fake.rpcCalls('webhook_delivery_record')
    assert.equal(rec.args.p_ok, false)
    assert.equal(rec.args.p_status_code, code)
    assert.equal(rec.args.p_error, error)
    assert.equal(h.fetchCalls.length, 1, 'a redirect must not be followed')
  }
})

test('a URL that breaks the rules is never fetched', async () => {
  claimWith([delivery({ url: 'https://169.254.169.254/latest' }), delivery({ delivery_id: 'del-2', url: 'http://plain.example.in' })])
  recordOk()
  await post()
  assert.equal(h.fetchCalls.length, 0)
  const recs = h.fake.rpcCalls('webhook_delivery_record')
  assert.equal(recs.length, 2)
  assert.ok(recs.every((r) => r.args.p_error === 'invalid_url' && r.args.p_ok === false))
})

test('a claim error or odd shape is 503; malformed rows are skipped, not guessed', async () => {
  h.fake.onRpc('webhook_deliveries_claim', () => ({ data: null, error: { message: 'x', code: '57014' } }))
  assert.equal((await post()).status, 503)
  h.reset({ env: ENV, fetch: async () => new Response('ok') })
  h.fake.onRpc('webhook_deliveries_claim', () => ({ data: { ok: true }, error: null }))
  assert.equal((await post()).status, 503)
  h.reset({ env: ENV, fetch: async () => new Response('ok') })
  claimWith([{ delivery_id: 'x' }, delivery({ secret: '' }), delivery({ delivery_id: 'good' })])
  recordOk()
  const body = await (await post()).json()
  assert.equal(body.claimed, 1)
  assert.equal(h.fetchCalls.length, 1)
})

test('an unrecorded result is counted, and the secret never appears in the response', async () => {
  claimWith([delivery()])
  h.fake.onRpc('webhook_delivery_record', () => ({ data: null, error: { message: 'down' } }))
  const res = await post()
  const text = await res.text()
  assert.equal(JSON.parse(text).unrecorded, 1)
  assert.ok(!text.includes(EP_SECRET))
})

test('a host that resolves to a private address is never fetched', async () => {
  const privateSets = [['127.0.0.1'], ['10.1.2.3'], ['169.254.169.254'], ['::1'], ['::ffff:10.0.0.1'], ['fd00::1'], ['93.184.216.34', '192.168.1.5']]
  for (const addresses of privateSets) {
    h.reset({
      env: ENV,
      fetch: async () => new Response('ok'),
      resolveDns: async (_host, type) => addresses.filter((a) => (type === 'A') === !a.includes(':')),
    })
    claimWith([delivery()])
    recordOk()
    await post()
    assert.equal(h.fetchCalls.length, 0, addresses.join(','))
    const [rec] = h.fake.rpcCalls('webhook_delivery_record')
    assert.equal(rec.args.p_ok, false)
    assert.equal(rec.args.p_error, 'private_address', addresses.join(','))
  }
})

test('a host that cannot be resolved is recorded as dns_failed and not fetched', async () => {
  const resolvers = [async () => [], async () => { throw new Error('NXDOMAIN') }]
  for (const resolveDns of resolvers) {
    h.reset({ env: ENV, fetch: async () => new Response('ok'), resolveDns })
    claimWith([delivery()])
    recordOk()
    await post()
    assert.equal(h.fetchCalls.length, 0)
    assert.equal(h.fake.rpcCalls('webhook_delivery_record')[0].args.p_error, 'dns_failed')
  }
})

test('a host with only public IPv6 addresses is sent to', async () => {
  h.reset({ env: ENV, fetch: async () => new Response('ok'), resolveDns: async (_h, type) => (type === 'AAAA' ? ['2606:2800:220:1:248:1893:25c8:1946'] : []) })
  claimWith([delivery()])
  recordOk()
  await post()
  assert.equal(h.fetchCalls.length, 1)
  assert.equal(h.fake.rpcCalls('webhook_delivery_record')[0].args.p_ok, true)
})
