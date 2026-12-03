#!/usr/bin/env node
/**
 * #70 item 7: outgoing signed webhooks — PGlite battery.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the full
 * supabase/migrations chain (including 20261203080000_agency_webhooks.sql) and calls the RPCs the way
 * PostgREST does: `SET ROLE authenticated` with `request.jwt.claims`. Service-role calls run as the owner.
 *
 * Contract under test:
 *   - Owner and dispatcher create endpoints; the signing secret is returned once and is never readable.
 *   - URLs must be public https host names on the default port; events must be known names.
 *   - At most 5 live endpoints per agency; names are unique; idempotent create.
 *   - Each LR status event queues one delivery per active, subscribed endpoint, with no notes in it.
 *   - The dispatcher claim leases due rows and counts the attempt; results back off, give up after 8,
 *     and 5 given-up deliveries in a row pause the endpoint. Stale results are ignored.
 *   - A test ping is tried once. Pause stops queueing; revoke closes what is pending.
 *   - Another agency, finance, viewer and anon cannot act; claim and record are service-role only.
 *
 * Evidence class: local DB only (PGlite, single session). No hosted PostgREST behaviour.
 *
 * Usage:  node scripts/agency_webhooks.db.test.mjs   (from the repo root)
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BOOTSTRAP } from './_pgliteBootstrap.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(here, '..')
const PGLITE_BASE = join(REPO_ROOT, 'frontend', 'node_modules', '@electric-sql', 'pglite')
const MIGRATIONS_DIR = join(REPO_ROOT, 'supabase', 'migrations')

if (!existsSync(PGLITE_BASE)) {
  console.error('FAIL: PGlite not found at ' + PGLITE_BASE + ' — run `npm ci` in frontend/ first.')
  process.exit(1)
}

const { PGlite } = await import(pathToFileURL(join(PGLITE_BASE, 'dist', 'index.js')).href)
const { uuid_ossp } = await import(pathToFileURL(join(PGLITE_BASE, 'dist', 'contrib', 'uuid_ossp.js')).href)

const db = await PGlite.create({ extensions: { uuid_ossp } })
const results = []

function record(name, pass, detail = '') {
  results.push({ name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}

function expect(cond, message) {
  if (!cond) throw new Error(message)
}

function firstLine(error) {
  const raw = error && error.message ? error.message : String(error)
  return raw.split('\n')[0].trim()
}

async function testCase(name, fn) {
  try {
    await fn()
    record(name, true)
  } catch (error) {
    record(name, false, firstLine(error))
  } finally {
    await db.exec('RESET ROLE')
  }
}

async function expectRaises(promise, expected) {
  try {
    await promise
  } catch (error) {
    const message = firstLine(error)
    expect(message.includes(expected), `expected error containing "${expected}", got: ${JSON.stringify(message)}`)
    return
  }
  throw new Error(`expected the call to raise "${expected}", but it succeeded`)
}

let seq = 0
const uid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`
let nonce = 0
const nx = (prefix) => `${prefix}-${++nonce}`

async function su(sql, params = []) {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', '{}', false)`)
  return db.query(sql, params)
}

async function asUser(userId, sql, params = []) {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ sub: userId, role: 'authenticated' })])
  await db.exec('SET ROLE authenticated')
  try {
    return await db.query(sql, params)
  } finally {
    await db.exec('RESET ROLE')
  }
}

async function asAnon(sql, params = []) {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', '{}', false)`)
  await db.exec('SET ROLE anon')
  try {
    return await db.query(sql, params)
  } finally {
    await db.exec('RESET ROLE')
  }
}

async function createUser(tag) {
  const id = uid()
  const email = `${tag}-${seq}@example.com`
  await su(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, '{}'::jsonb)`, [id, email])
  await su(`INSERT INTO public.users (id, email) VALUES ($1, $2)`, [id, email])
  return id
}

async function createAgency(ownerId, tag) {
  const id = uid()
  await su(
    `INSERT INTO public.transport_agencies (id, user_id, company_name, city, status, gstin, pan_number, contact_phone)
     VALUES ($1, $2, $3, 'Delhi', 'approved', $4, $5, '9999999999')`,
    [id, ownerId, `${tag} Transport Pvt Ltd`, `07ABCDE${1000 + seq}A1Z5`, `ABCDE${4000 + seq}Q`]
  )
  return id
}

async function seedStaff(agencyId, tag, scope) {
  const userId = await createUser(tag)
  await su(`INSERT INTO public.agency_memberships (id, agency_id, user_id, scope, status) VALUES ($1, $2, $3, $4, 'active')`, [
    uid(), agencyId, userId, scope,
  ])
  return userId
}

async function seedConsignment(agencyId, tag) {
  const agr = uid()
  await su(
    `INSERT INTO public.agency_client_agreements (id, agency_id, client_name, status, idempotency_key)
     VALUES ($1, $2, $3, 'active', $4)`,
    [agr, agencyId, `${tag} Secret Client`, nx('agr')]
  )
  const order = uid()
  await su(
    `INSERT INTO public.agency_orders (id, agency_id, agreement_id, client_order_ref, status, version)
     VALUES ($1, $2, $3, $4, 'planned', 1)`,
    [order, agencyId, agr, nx('ref')]
  )
  const id = uid()
  const gr = `AGY/2026-27/${String(seq).padStart(6, '0')}`
  await su(
    `INSERT INTO public.agency_consignments (id, agency_id, order_id, gr_number, status, qr_token, idempotency_key)
     VALUES ($1, $2, $3, $4, 'created', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), $5)`,
    [id, agencyId, order, gr, nx('con')]
  )
  await su(
    `INSERT INTO public.agency_consignment_events (consignment_id, agency_id, event, from_status, to_status, note, version_after, created_at)
     VALUES ($1, $2, 'created', NULL, 'created', 'call Ramesh on 98100 00000', 1, now() - interval '2 hours')`,
    [id, agencyId]
  )
  return { id, gr }
}



const call = async (userId, sql, params = []) => (await asUser(userId, sql, params)).rows[0].r
const create = (userId, name, url, events, key = nx('ep')) =>
  call(userId, `SELECT public.agency_webhook_endpoint_create($1, $2, $3::text[], $4) AS r`, [name, url, events, key])
const setStatus = (userId, id, to, version) =>
  call(userId, `SELECT public.agency_webhook_endpoint_set_status($1::uuid, $2, $3) AS r`, [id, to, version])
const versionOf = async (id) => (await su(`SELECT version FROM public.agency_webhook_endpoints WHERE id = $1`, [id])).rows[0].version
const endpointRow = async (id) => (await su(`SELECT * FROM public.agency_webhook_endpoints WHERE id = $1`, [id])).rows[0]
const deliveriesOf = async (endpointId) =>
  (await su(`SELECT * FROM public.agency_webhook_deliveries WHERE endpoint_id = $1 ORDER BY created_at, id`, [endpointId])).rows
const claim = async (limit = 25) => (await su(`SELECT public.webhook_deliveries_claim($1, 60) AS r`, [limit])).rows[0].r.deliveries
const recordResult = async (id, attempt, ok, code = null, error = null) =>
  (await su(`SELECT public.webhook_delivery_record($1::uuid, $2, $3, $4, $5) AS r`, [id, attempt, ok, code, error])).rows[0].r
const makeDue = (id) => su(`UPDATE public.agency_webhook_deliveries SET next_attempt_at = now() - interval '1 second' WHERE id = $1`, [id])
const addEvent = (agencyId, consignmentId, event, from, to) =>
  su(
    `INSERT INTO public.agency_consignment_events (consignment_id, agency_id, event, from_status, to_status, note, version_after)
     VALUES ($1, $2, $3, $4, $5, 'driver Suresh 98100 11111', 2) RETURNING id`,
    [consignmentId, agencyId, event, from, to]
  ).then((r) => r.rows[0].id)

const URL_OK = 'https://erp.client-example.in/hooks/truckopti?src=1'
const ALL = ['consignment.created', 'consignment.picked_up', 'consignment.in_transit', 'consignment.delivered',
  'consignment.receipt_confirmed', 'consignment.disputed']

async function main() {
  await db.exec(BOOTSTRAP)
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
  for (const file of files) {
    try {
      await db.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'))
    } catch (error) {
      throw new Error(`migration ${file} failed: ${firstLine(error)}`)
    }
  }
  console.log(`migrations applied: ${files.length} (last=${files[files.length - 1]})`)

  const ownerA = await createUser('owner-a')
  const agencyA = await createAgency(ownerA, 'Alpha')
  const dispatcherA = await seedStaff(agencyA, 'disp-a', 'dispatcher')
  const fleetA = await seedStaff(agencyA, 'fleet-a', 'fleet_manager')
  const financeA = await seedStaff(agencyA, 'fin-a', 'finance')
  const viewerA = await seedStaff(agencyA, 'view-a', 'viewer')
  const ownerB = await createUser('owner-b')
  const agencyB = await createAgency(ownerB, 'Beta')
  const dispatcherB = await seedStaff(agencyB, 'disp-b', 'dispatcher')
  const c1 = await seedConsignment(agencyA, 'Alpha')

  let ep1
  let secret1

  await testCase('W01. the dispatcher creates an endpoint; the secret is returned once and cannot be read', async () => {
    const r = await create(dispatcherA, '  Client ERP  ', URL_OK, ['consignment.delivered', 'consignment.created', 'consignment.delivered'], 'key-1')
    expect(r.ok === true && r.replay === false && /^whsec_[0-9a-f]{64}$/.test(r.secret), JSON.stringify(r))
    ep1 = r.endpoint_id
    secret1 = r.secret
    const row = await endpointRow(ep1)
    expect(row.name === 'Client ERP' && row.secret_hint === secret1.slice(-4) && row.status === 'active', JSON.stringify(row))
    expect(JSON.stringify(row.events) === JSON.stringify(['consignment.created', 'consignment.delivered']), `events ${JSON.stringify(row.events)}`)
    await expectRaises(asUser(dispatcherA, `SELECT signing_secret FROM public.agency_webhook_endpoints`), 'permission denied')
    const visible = (await asUser(dispatcherA, `SELECT id, secret_hint FROM public.agency_webhook_endpoints`)).rows
    expect(visible.length === 1 && visible[0].id === ep1, JSON.stringify(visible))
  })

  await testCase('W02. a repeated create returns the same endpoint with no secret; a reused key with other content is refused', async () => {
    const again = await create(dispatcherA, 'Client ERP', URL_OK, ['consignment.created', 'consignment.delivered'], 'key-1')
    expect(again.ok === true && again.replay === true && again.endpoint_id === ep1 && again.secret === null, JSON.stringify(again))
    const reused = await create(dispatcherA, 'Other', URL_OK, ['consignment.created'], 'key-1')
    expect(reused.ok === false && reused.error === 'idempotency_key_reused', JSON.stringify(reused))
    const dup = await create(ownerA, 'Client ERP', URL_OK, ['consignment.created'])
    expect(dup.ok === false && dup.error === 'name_exists', JSON.stringify(dup))
  })

  await testCase('W03. only public https host names on the default port are accepted', async () => {
    const bad = [
      ['http://erp.client.in/h', 'url_not_https'],
      ['ftp://erp.client.in/h', 'url_not_https'],
      ['https://10.0.0.5/h', 'url_ip_address'],
      ['https://169.254.169.254/latest', 'url_ip_address'],
      ['https://[::1]/h', 'url_ip_address'],
      ['https://user:pass@erp.client.in/h', 'url_has_credentials'],
      ['https://erp.client.in:8080/h', 'url_port'],
      ['https://localhost/h', 'url_private_host'],
      ['https://db.internal/h', 'url_private_host'],
      ['https://printer.local/h', 'url_private_host'],
      ['https://intranet/h', 'url_invalid'],
      ['https://erp client.in/h', 'url_invalid'],
      ['https://', 'url_invalid'],
      ['', 'url_required'],
      ['https://erp.client.in/' + 'a'.repeat(500), 'url_too_long'],
    ]
    for (const [url, reason] of bad) {
      const r = await create(dispatcherA, nx('bad'), url, ['consignment.created'])
      expect(r.ok === false && r.error === 'invalid_url' && r.reason === reason, `${url.slice(0, 40)}: ${JSON.stringify(r)}`)
    }
    const port = await create(dispatcherA, 'Port 443', 'https://ERP.Client.in:443/x', ['consignment.created'])
    expect(port.ok === true, JSON.stringify(port))
    await setStatus(dispatcherA, port.endpoint_id, 'revoked', 1)
  })

  await testCase('W04. events must be a non-empty list of known names', async () => {
    for (const events of [[], null, ['consignment.lost'], ['ping']]) {
      const r = await create(dispatcherA, nx('ev'), URL_OK, events)
      expect(r.ok === false && r.error === 'invalid_events', `${JSON.stringify(events)}: ${JSON.stringify(r)}`)
    }
  })

  await testCase('W05. finance, viewer and fleet manager cannot manage endpoints; anon cannot call at all', async () => {
    for (const who of [financeA, viewerA, fleetA]) {
      await expectRaises(create(who, nx('x'), URL_OK, ['consignment.created']), 'Your access scope does not allow this action.')
      expect((await asUser(who, `SELECT id FROM public.agency_webhook_endpoints`)).rows.length === 0, 'scope can see endpoints')
    }
    await expectRaises(asAnon(`SELECT public.agency_webhook_endpoint_create('a', 'https://a.in', ARRAY['consignment.created'], 'k')`), 'permission denied')
  })

  await testCase('W06. at most 5 live endpoints; a revoked one frees a place', async () => {
    const made = []
    for (let i = 0; i < 4; i += 1) {
      const r = await create(ownerA, `Spare ${i}`, URL_OK, ['consignment.disputed'])
      expect(r.ok === true, JSON.stringify(r))
      made.push(r.endpoint_id)
    }
    const sixth = await create(ownerA, 'Sixth', URL_OK, ['consignment.disputed'])
    expect(sixth.ok === false && sixth.error === 'too_many_endpoints' && sixth.limit === 5, JSON.stringify(sixth))
    for (const id of made) expect((await setStatus(ownerA, id, 'revoked', 1)).ok === true, 'revoke failed')
  })

  let ep2
  await testCase('W07. an LR event queues one delivery per active subscribed endpoint, without notes', async () => {
    const r2 = await create(dispatcherA, 'Second', 'https://hooks.other-client.com/in', ALL)
    ep2 = r2.endpoint_id
    const paused = await create(dispatcherA, 'Paused one', 'https://hooks.third.com/in', ALL)
    expect((await setStatus(dispatcherA, paused.endpoint_id, 'paused', 1)).ok === true, 'pause failed')

    const evId = await addEvent(agencyA, c1.id, 'pickup_scanned', 'created', 'picked_up')
    expect((await deliveriesOf(ep1)).length === 0, 'ep1 is not subscribed to picked_up')
    expect((await deliveriesOf(paused.endpoint_id)).length === 0, 'a paused endpoint got a delivery')
    const d2 = await deliveriesOf(ep2)
    expect(d2.length === 1 && d2[0].event_type === 'consignment.picked_up' && d2[0].source_event_id === evId, JSON.stringify(d2))
    const p = d2[0].payload
    expect(p.id === evId && p.type === 'consignment.picked_up' && p.data.gr_number === c1.gr, JSON.stringify(p))
    expect(p.data.status === 'picked_up' && p.data.previous_status === 'created' && typeof p.data.client_order_ref === 'string', JSON.stringify(p))
    expect(!JSON.stringify(p).includes('Suresh') && !JSON.stringify(p).includes('98100'), 'the note leaked into the payload')

    await addEvent(agencyA, c1.id, 'delivery_scanned', 'in_transit', 'delivered')
    expect((await deliveriesOf(ep1)).length === 1 && (await deliveriesOf(ep2)).length === 2, 'delivered fan-out wrong')
    const cB = await seedConsignment(agencyB, 'Beta')
    await addEvent(agencyB, cB.id, 'pickup_scanned', 'created', 'picked_up')
    expect((await deliveriesOf(ep2)).length === 2, 'another agency event reached this endpoint')
  })

  await testCase('W08. a claim leases due deliveries with URL and secret and counts the attempt once', async () => {
    const got = await claim()
    const forEp1 = got.filter((d) => d.url === URL_OK)
    expect(got.length === 3 && forEp1.length === 1, JSON.stringify(got.map((d) => d.event_type)))
    expect(forEp1[0].secret === secret1 && forEp1[0].attempt === 1 && forEp1[0].event_type === 'consignment.delivered', JSON.stringify(forEp1[0]).slice(0, 120))
    expect((await claim()).length === 0, 'leased rows were claimed again')
  })

  await testCase('W09. success is final; failure backs off; a stale result is ignored', async () => {
    const [dDelivered] = await deliveriesOf(ep1)
    const ok = await recordResult(dDelivered.id, 1, true, 204)
    expect(ok.ok === true && ok.status === 'delivered', JSON.stringify(ok))
    const after = (await deliveriesOf(ep1))[0]
    expect(after.status === 'delivered' && after.delivered_at !== null && after.last_status_code === 204, JSON.stringify(after))
    expect((await recordResult(dDelivered.id, 1, false, 500)).error === 'stale_attempt', 'a second result changed a delivered row')

    const [first] = await deliveriesOf(ep2)
    const retry = await recordResult(first.id, 1, false, 503, 'HTTP 503')
    expect(retry.status === 'retrying', JSON.stringify(retry))
    const row = (await deliveriesOf(ep2))[0]
    const gap = (new Date(row.next_attempt_at) - Date.now()) / 1000
    expect(row.status === 'pending' && row.locked_until === null && row.last_error === 'HTTP 503' && gap > 30 && gap < 90, `gap ${gap} ${JSON.stringify(row)}`)
    expect((await recordResult(first.id, 7, false, 500)).error === 'stale_attempt', 'a wrong attempt number was accepted')
    expect((await claim()).length === 0, 'a backed-off delivery was claimed early')
  })

  await testCase('W10. after 8 attempts a delivery gives up; 5 in a row pause the endpoint', async () => {
    const [first] = await deliveriesOf(ep2)
    for (let attempt = 2; attempt <= 8; attempt += 1) {
      await makeDue(first.id)
      const got = await claim()
      const d = got.find((x) => x.delivery_id === first.id)
      expect(d && d.attempt === attempt, `attempt ${attempt}: ${JSON.stringify(got.map((x) => x.attempt))}`)
      const r = await recordResult(first.id, attempt, false, null, 'timeout')
      expect(r.status === (attempt === 8 ? 'failed' : 'retrying'), `attempt ${attempt}: ${JSON.stringify(r)}`)
    }
    expect((await endpointRow(ep2)).failure_streak === 1, 'streak not counted')
    await su(`UPDATE public.agency_webhook_endpoints SET failure_streak = 4 WHERE id = $1`, [ep2])
    const second = (await deliveriesOf(ep2))[1]
    await su(`UPDATE public.agency_webhook_deliveries SET attempts = 8, locked_until = now() + interval '1 minute' WHERE id = $1`, [second.id])
    const r = await recordResult(second.id, 8, false, 500)
    expect(r.status === 'failed', JSON.stringify(r))
    const ep = await endpointRow(ep2)
    expect(ep.status === 'paused' && ep.paused_reason === 'failing' && ep.failure_streak === 5, JSON.stringify(ep))
  })

  await testCase('W11. resuming resets the failure count; a test ping is queued once and tried once', async () => {
    const resumed = await setStatus(dispatcherA, ep2, 'active', await versionOf(ep2))
    expect(resumed.ok === true && (await endpointRow(ep2)).failure_streak === 0 && (await endpointRow(ep2)).paused_reason === null, JSON.stringify(resumed))
    const t1 = await call(dispatcherA, `SELECT public.agency_webhook_endpoint_send_test($1::uuid) AS r`, [ep2])
    const t2 = await call(dispatcherA, `SELECT public.agency_webhook_endpoint_send_test($1::uuid) AS r`, [ep2])
    expect(t1.ok === true && t2.ok === true && t2.replay === true && t2.delivery_id === t1.delivery_id, JSON.stringify([t1, t2]))
    const got = await claim()
    const ping = got.find((d) => d.delivery_id === t1.delivery_id)
    expect(ping && ping.event_type === 'ping' && ping.payload.type === 'ping', JSON.stringify(got))
    const r = await recordResult(ping.delivery_id, 1, false, 404, 'HTTP 404')
    expect(r.status === 'failed', JSON.stringify(r))
    expect((await endpointRow(ep2)).failure_streak === 0, 'a failed ping counted towards pausing')
  })

  await testCase('W12. a lease that runs out is claimed again, and closed once its last attempt never reports', async () => {
    const t = await call(dispatcherA, `SELECT public.agency_webhook_endpoint_send_test($1::uuid) AS r`, [ep2])
    const got = await claim()
    expect(got.some((d) => d.delivery_id === t.delivery_id), 'ping not claimed')
    await su(`UPDATE public.agency_webhook_deliveries SET locked_until = now() - interval '1 second' WHERE id = $1`, [t.delivery_id])
    await claim()
    const row = (await su(`SELECT status, last_error FROM public.agency_webhook_deliveries WHERE id = $1`, [t.delivery_id])).rows[0]
    expect(row.status === 'failed' && row.last_error === 'no_result', JSON.stringify(row))
  })

  await testCase('W13. pausing stops queueing; revoking closes pending deliveries and is final', async () => {
    const v = await versionOf(ep1)
    expect((await setStatus(dispatcherA, ep1, 'paused', v)).ok === true, 'pause failed')
    await addEvent(agencyA, c1.id, 'receipt_signed', 'delivered', 'delivered')
    await addEvent(agencyA, c1.id, 'delivery_scanned', 'in_transit', 'delivered')
    expect((await deliveriesOf(ep1)).length === 1, 'a paused endpoint got a new delivery')
    const pending = (await deliveriesOf(ep2)).filter((d) => d.status === 'pending')
    expect(pending.length >= 1, 'expected a pending delivery on ep2')
    expect((await setStatus(dispatcherA, ep2, 'revoked', await versionOf(ep2))).ok === true, 'revoke failed')
    expect((await deliveriesOf(ep2)).every((d) => d.status !== 'pending'), 'pending deliveries remain after revoke')
    const back = await setStatus(dispatcherA, ep2, 'active', await versionOf(ep2))
    expect(back.ok === false && back.error === 'illegal_transition', JSON.stringify(back))
    const test = await call(dispatcherA, `SELECT public.agency_webhook_endpoint_send_test($1::uuid) AS r`, [ep2])
    expect(test.ok === false && test.error === 'endpoint_not_active', JSON.stringify(test))
  })

  await testCase('W14. rotate and update need the current version; rotate returns a new secret once', async () => {
    const v = await versionOf(ep1)
    const stale = await call(dispatcherA, `SELECT public.agency_webhook_endpoint_rotate_secret($1::uuid, $2) AS r`, [ep1, v - 1])
    expect(stale.ok === false && stale.error === 'version_conflict' && stale.current_version === v, JSON.stringify(stale))
    const r = await call(dispatcherA, `SELECT public.agency_webhook_endpoint_rotate_secret($1::uuid, $2) AS r`, [ep1, v])
    expect(r.ok === true && r.secret !== secret1 && /^whsec_[0-9a-f]{64}$/.test(r.secret) && r.version === v + 1, JSON.stringify(r))
    const u = await call(dispatcherA, `SELECT public.agency_webhook_endpoint_update($1::uuid, $2, $3::text[], $4) AS r`, [
      ep1, 'https://new.client-example.in/h', ['consignment.disputed'], v + 1,
    ])
    expect(u.ok === true && u.version === v + 2, JSON.stringify(u))
    const bad = await call(dispatcherA, `SELECT public.agency_webhook_endpoint_update($1::uuid, $2, $3::text[], $4) AS r`, [
      ep1, 'http://new.client-example.in/h', ['consignment.disputed'], v + 2,
    ])
    expect(bad.ok === false && bad.error === 'invalid_url' && bad.reason === 'url_not_https', JSON.stringify(bad))
    const row = await endpointRow(ep1)
    expect(row.url === 'https://new.client-example.in/h' && JSON.stringify(row.events) === '["consignment.disputed"]', JSON.stringify(row))
  })

  await testCase('W15. another agency cannot see or act on these endpoints or deliveries', async () => {
    for (const sql of [
      `SELECT public.agency_webhook_endpoint_set_status($1::uuid, 'paused', 1) AS r`,
      `SELECT public.agency_webhook_endpoint_rotate_secret($1::uuid, 1) AS r`,
      `SELECT public.agency_webhook_endpoint_send_test($1::uuid) AS r`,
    ]) {
      const r = await call(dispatcherB, sql, [ep1])
      expect(r.ok === false && r.error === 'endpoint_not_found', `${sql}: ${JSON.stringify(r)}`)
    }
    expect((await asUser(dispatcherB, `SELECT id FROM public.agency_webhook_endpoints`)).rows.length === 0, 'B sees A endpoints')
    expect((await asUser(dispatcherB, `SELECT id FROM public.agency_webhook_deliveries`)).rows.length === 0, 'B sees A deliveries')
  })

  await testCase('W16. claim and record are service-role only; no client role writes the tables directly', async () => {
    const fns = ['public.webhook_deliveries_claim(integer, integer)', 'public.webhook_delivery_record(uuid, integer, boolean, integer, text)']
    for (const fn of fns) {
      const g = (await su(
        `SELECT has_function_privilege('authenticated', $1, 'EXECUTE') AS a, has_function_privilege('anon', $1, 'EXECUTE') AS n,
                has_function_privilege('service_role', $1, 'EXECUTE') AS s`, [fn])).rows[0]
      expect(!g.a && !g.n && g.s, `${fn}: ${JSON.stringify(g)}`)
    }
    await expectRaises(asUser(ownerA, `SELECT public.webhook_deliveries_claim(10, 60)`), 'permission denied')
    for (const sql of [
      `INSERT INTO public.agency_webhook_endpoints (agency_id, name, url, events, signing_secret, secret_hint, idempotency_key) VALUES ('${agencyA}', 'x', 'https://a.in', ARRAY['consignment.created'], 'whsec_${'0'.repeat(64)}', '0000', 'k')`,
      `UPDATE public.agency_webhook_deliveries SET status = 'delivered'`,
      `DELETE FROM public.agency_webhook_deliveries`,
    ]) {
      await expectRaises(asUser(ownerA, sql), 'permission denied')
    }
  })

  const failed = results.filter((r) => !r.pass)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('FATAL', error)
  process.exit(1)
})
