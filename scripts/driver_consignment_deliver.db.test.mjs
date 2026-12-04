#!/usr/bin/env node
/**
 * #70 item 3 (part 2): the driver records a consignment delivery from the driver app — PGlite battery.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the full
 * supabase/migrations chain (including 20261208050000_driver_consignment_deliver.sql) and calls the RPCs the
 * way PostgREST does: `SET ROLE authenticated` with `request.jwt.claims`.
 *
 * Contract under test:
 *   - agency_driver_consignment_for_job returns the LR, status, version, route labels and the attempts left
 *     for the caller's own live trip; another driver gets not_assigned; the code is never in the payload.
 *   - agency_driver_consignment_deliver: the assigned driver delivers with the right code (code_confirmed),
 *     without a code (not confirmed), or with the receiver's name, condition and note; the same rules as the
 *     staff command: receiver required, note for damaged/short, version check, in_transit only.
 *   - A wrong code is counted and kept; the fifth locks the code for 15 minutes; a right code during the lock is
 *     refused; the lock answer carries locked_until.
 *   - A different driver is refused (not_assigned) even with a correct code; a consignment not on the trip is
 *     not_found; an already delivered consignment is already_delivered.
 *   - A replay with the same key by the same driver returns the same answer; the same key by another driver is
 *     idempotency_key_reused.
 *   - The driver role cannot SELECT delivery_code (directly or through the driver RPCs); anon is denied.
 *   - The staff command agency_consignment_record_delivery still works unchanged.
 *
 * Evidence class: local DB only (PGlite, single session). No hosted PostgREST behaviour. No live database.
 *
 * Usage:  node scripts/driver_consignment_deliver.db.test.mjs   (from the repo root)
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

async function seedDriver(tag, status = 'approved') {
  const userId = await createUser(tag)
  const driverId = uid()
  await su(
    `INSERT INTO public.drivers (id, user_id, full_name, phone, vehicle_type, status, is_online, pan_number)
     VALUES ($1, $2, $3, $4, 'eicher_14ft', $5, true, 'ABCDE1234F')`,
    [driverId, userId, `${tag} Driver`, `9${String(seq).padStart(9, '0')}`, status]
  )
  return { userId, driverId }
}

/** Active employment at the agency: the job guard refuses a driver the agency does not employ. */
async function employDriver(agencyId, driverId, tag) {
  await su(
    `INSERT INTO public.agency_driver_employment (id, agency_id, driver_id, licence_number, licence_class, licence_expiry, status)
     VALUES ($1, $2, $3, $4, 'HGV', '2030-01-01', 'active')`,
    [uid(), agencyId, driverId, `DL-${tag}-${seq}`]
  )
}

/** Agreement, one pickup and one drop site (named so the route labels can be checked). */
async function seedRoute(agencyId) {
  const agr = uid()
  await su(
    `INSERT INTO public.agency_client_agreements (id, agency_id, client_name, status, idempotency_key)
     VALUES ($1, $2, 'Acme Cement', 'active', $3)`,
    [agr, agencyId, nx('dlv-agr')]
  )
  const mk = async (kind, label, city) => {
    const id = uid()
    await su(
      `INSERT INTO public.agency_client_sites
         (id, agency_id, agreement_id, site_kind, label, address_line, city, state, pincode, status, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, '1 Test Road', $6, 'Maharashtra', '411001', 'active', $7)`,
      [id, agencyId, agr, kind, label, city, nx('dlv-site')]
    )
    return id
  }
  return { agr, pickup: await mk('ship_to', 'Okhla Warehouse', 'Delhi'), drop: await mk('ship_to', 'Pune Depot', 'Pune') }
}

/** One trip: shipment, agency job with the driver, the driver's offer, a load plan load with its job link. */
async function seedTrip(agencyId, route, driverId, offerStatus = 'accepted', tag = 'trip') {
  const shipmentId = uid()
  await su(
    `INSERT INTO public.shipments
       (id, shipment_id, origin, destination, status, total_weight, estimated_cost,
        vehicle_type, pickup_date, goods_description, estimated_value)
     VALUES ($1, $2, 'Okhla Warehouse', 'Pune Depot', 'pending', 1000, 18500, 'eicher_14ft', '2026-12-10', 'Cement', 75000)`,
    [shipmentId, `DLV-${tag}-${++seq}-${Date.now()}`]
  )
  const jobId = uid()
  await su(
    `INSERT INTO public.agency_jobs (id, agency_id, shipment_id, fare, status, driver_id)
     VALUES ($1, $2, $3, 15000, 'in_transit', $4)`,
    [jobId, agencyId, shipmentId, driverId]
  )
  const offerId = uid()
  await su(
    `INSERT INTO public.job_offers (id, shipment_id, driver_id, expires_at, status, agency_job_id)
     VALUES ($1, $2, $3, NOW() + interval '1 hour', $4, $5)`,
    [offerId, shipmentId, driverId, offerStatus, jobId]
  )
  const truckId = uid()
  await su(
    `INSERT INTO public.agency_trucks (id, agency_id, vehicle_type, rc_number, payload_kg)
     VALUES ($1, $2, 'eicher_14ft', $3, 1000)`,
    [truckId, agencyId, nx('DL01-DLV')]
  )
  const planId = uid()
  await su(
    `INSERT INTO public.agency_load_plans (id, agency_id, name, status, plan_version, version, idempotency_key)
     VALUES ($1, $2, $3, 'draft', 1, 1, $4)`,
    [planId, agencyId, nx('DLV plan'), nx('dlv-plan')]
  )
  const loadId = uid()
  await su(
    `INSERT INTO public.agency_load_plan_loads (id, plan_id, agency_id, truck_id, total_kg, utilization_pct)
     VALUES ($1, $2, $3, $4, 1000, 100)`,
    [loadId, planId, agencyId, truckId]
  )
  await su(
    `INSERT INTO public.agency_load_plan_jobs (load_id, plan_id, agency_id, agency_job_id, shipment_id)
     VALUES ($1, $2, $3, $4, $5)`,
    [loadId, planId, agencyId, jobId, shipmentId]
  )
  return { jobId, offerId, loadId, planId, agencyId, route, driverId }
}

/** A consignment (LR) on the trip: one order with one line in the trip's load, a pickup and drop site. */
async function attachConsignment(trip, status = 'in_transit') {
  const orderId = uid()
  await su(
    `INSERT INTO public.agency_orders (id, agency_id, agreement_id, client_order_ref, status, version)
     VALUES ($1, $2, $3, $4, 'planned', 1)`,
    [orderId, trip.agencyId, trip.route.agr, nx('DLV-ORD')]
  )
  const lineId = uid()
  await su(
    `INSERT INTO public.agency_order_lines
       (id, agency_id, order_id, line_no, sku, description, quantity, unit, weight_per_unit_kg, length_m, width_m, height_m,
        pickup_site_id, drop_site_id, pickup_from, pickup_to, delivery_from, delivery_to)
     VALUES ($1, $2, $3, 1, 'SKU-DLV', 'Cement bags', 40, 'kg', 25, 1, 1, 1, $4, $5,
             '2026-12-10T04:30:00Z', '2026-12-10T08:30:00Z', '2026-12-11T04:30:00Z', '2026-12-11T12:30:00Z')`,
    [lineId, trip.agencyId, orderId, trip.route.pickup, trip.route.drop]
  )
  await su(
    `INSERT INTO public.agency_load_plan_lines (load_id, plan_id, agency_id, order_line_id, quantity)
     VALUES ($1, $2, $3, $4, 40)`,
    [trip.loadId, trip.planId, trip.agencyId, lineId]
  )
  const id = uid()
  const gr = `DLV/2026-27/${String(seq).padStart(6, '0')}`
  await su(
    `INSERT INTO public.agency_consignments (id, agency_id, order_id, gr_number, status, qr_token, idempotency_key)
     VALUES ($1, $2, $3, $4, 'created', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), $5)`,
    [id, trip.agencyId, orderId, gr, nx('dlv-con')]
  )
  if (status !== 'created') {
    await su(`UPDATE public.agency_consignments SET status = $2 WHERE id = $1`, [id, status])
  }
  return { id, gr }
}

const stateOf = async (id) =>
  (
    await su(
      `SELECT status, version, delivery_code, delivery_code_failures, delivery_code_locked_until
       FROM public.agency_consignments WHERE id = $1`,
      [id]
    )
  ).rows[0]
const deliveryOf = async (id) =>
  (await su(`SELECT * FROM public.agency_consignment_deliveries WHERE consignment_id = $1`, [id])).rows[0]
const wrongCode = (code) => String((Number(code) + 1) % 10000).padStart(4, '0')

const forJob = async (userId, offerId) =>
  (await asUser(userId, `SELECT public.agency_driver_consignment_for_job($1::uuid) AS r`, [offerId])).rows[0].r

const deliverAs = async (userId, offerId, consignmentId, o = {}) =>
  (
    await asUser(
      userId,
      `SELECT public.agency_driver_consignment_deliver($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8) AS r`,
      [
        offerId,
        consignmentId,
        o.version === undefined ? (await stateOf(consignmentId)).version : o.version,
        o.key ?? nx('drv-dlv'),
        o.receivedBy === undefined ? 'Suresh Kumar' : o.receivedBy,
        o.condition ?? 'good',
        o.note ?? null,
        o.code ?? null,
      ]
    )
  ).rows[0].r

const staffDeliver = async (userId, consignmentId, o = {}) =>
  (
    await asUser(
      userId,
      `SELECT public.agency_consignment_record_delivery($1::uuid, $2, $3, $4, $5, $6, $7) AS r`,
      [consignmentId, o.version ?? (await stateOf(consignmentId)).version, o.key ?? nx('stf-dlv'), o.receivedBy ?? 'Gate Clerk', o.condition ?? 'good', o.note ?? null, o.code ?? null]
    )
  ).rows[0].r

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

  const ownerA = await createUser('dlv-owner-a')
  const agencyA = await createAgency(ownerA, 'DeliverA')
  const dispatcherA = await seedStaff(agencyA, 'dlv-disp-a', 'dispatcher')
  const driver1 = await seedDriver('dlv-driver-1')
  const driver2 = await seedDriver('dlv-driver-2')
  await employDriver(agencyA, driver1.driverId, 'd1')
  await employDriver(agencyA, driver2.driverId, 'd2')
  const route = await seedRoute(agencyA)

  const trip = await seedTrip(agencyA, route, driver1.driverId, 'accepted', 'd1')
  const tripCtx = { ...trip, agencyId: agencyA, route }
  const c1 = await attachConsignment(tripCtx) // read + right-code delivery
  const c2 = await attachConsignment(tripCtx) // wrong codes and lockout
  const c3 = await attachConsignment(tripCtx) // already delivered later
  const c4 = await attachConsignment(tripCtx) // damaged with note, no code
  const c5 = await attachConsignment(tripCtx) // other driver refused
  const c6 = await attachConsignment(tripCtx, 'picked_up') // not yet in transit
  const c7 = await attachConsignment(tripCtx) // replay
  const cStaff = await attachConsignment({ ...tripCtx, offerId: null }, 'in_transit') // staff path, linked or not
  // Remove the staff consignment from the trip so it is a plain staff LR.
  await su(`DELETE FROM public.agency_load_plan_lines WHERE order_line_id IN (SELECT ol.id FROM public.agency_order_lines ol JOIN public.agency_consignments c ON c.order_id = ol.order_id WHERE c.id = $1)`, [cStaff.id])
  const otherTrip = await seedTrip(agencyA, route, driver2.driverId, 'in_transit', 'd2')
  const c8 = await attachConsignment({ ...otherTrip, agencyId: agencyA, route })

  await testCase('D01. the assigned driver reads the LR, route labels and attempts left; the code never appears', async () => {
    const r = await forJob(driver1.userId, trip.offerId)
    expect(r.ok === true, `read refused: ${JSON.stringify(r)}`)
    const row = r.consignments.find((x) => x.consignment_id === c1.id)
    expect(row, 'consignment c1 not in the trip read')
    expect(row.gr_number === c1.gr && row.status === 'in_transit', `row ${JSON.stringify(row)}`)
    expect(row.attempts_remaining === 5 && row.delivery_recorded === false, `attempts/recorded ${JSON.stringify(row)}`)
    expect(row.pickup_sites[0].label === 'Okhla Warehouse' && row.drop_sites[0].label === 'Pune Depot', 'route labels')
    const code = (await stateOf(c1.id)).delivery_code
    const text = JSON.stringify(r)
    expect(!text.includes('delivery_code') && !text.includes(`"${code}"`), 'delivery code present in the driver read')
    expect(!/qr_token|tracking_token/.test(text), 'token key present in the driver read')
  })

  await testCase('D02. a different driver gets not_assigned from the trip read', async () => {
    const r = await forJob(driver2.userId, trip.offerId)
    expect(r.ok === false && r.error === 'not_assigned', JSON.stringify(r))
  })

  await testCase('D03. the assigned driver delivers with the right code: delivered, code_confirmed, driver recorded', async () => {
    const code = (await stateOf(c1.id)).delivery_code
    const r = await deliverAs(driver1.userId, trip.offerId, c1.id, { code, receivedBy: 'Suresh Kumar' })
    expect(r.ok === true && r.status === 'delivered' && r.code_confirmed === true && r.version === 2, JSON.stringify(r))
    const d = await deliveryOf(c1.id)
    expect(d && d.code_confirmed === true && d.received_by === 'Suresh Kumar' && d.recorded_by === driver1.userId, `record ${JSON.stringify(d)}`)
    const ev = (await su(`SELECT event, actor FROM public.agency_consignment_events WHERE consignment_id = $1 AND event = 'delivery_scanned'`, [c1.id])).rows
    expect(ev.length === 1 && ev[0].actor === driver1.userId, `event ${JSON.stringify(ev)}`)
  })

  await testCase('D04. a wrong code is counted: attempts 4, 3, 2, 1, then the fifth locks for 15 minutes', async () => {
    const code = (await stateOf(c2.id)).delivery_code
    const wrong = wrongCode(code)
    const seen = []
    for (let i = 0; i < 4; i += 1) {
      const r = await deliverAs(driver1.userId, trip.offerId, c2.id, { code: wrong })
      expect(r.ok === false && r.error === 'code_incorrect', `attempt ${i + 1}: ${JSON.stringify(r)}`)
      seen.push(r.attempts_remaining)
    }
    expect(seen.join(',') === '4,3,2,1', `attempts ${seen.join(',')}`)
    const fifth = await deliverAs(driver1.userId, trip.offerId, c2.id, { code: wrong })
    expect(fifth.ok === false && fifth.error === 'code_locked' && fifth.locked_until, JSON.stringify(fifth))
    const s = await stateOf(c2.id)
    expect(s.status === 'in_transit' && s.delivery_code_locked_until !== null, `state ${JSON.stringify(s)}`)
    const read = (await forJob(driver1.userId, trip.offerId)).consignments.find((x) => x.consignment_id === c2.id)
    expect(read.attempts_remaining === 0 && read.locked_until, `read during lock ${JSON.stringify(read)}`)
  })

  await testCase('D05. during the lock even the right code is refused', async () => {
    const code = (await stateOf(c2.id)).delivery_code
    const r = await deliverAs(driver1.userId, trip.offerId, c2.id, { code })
    expect(r.ok === false && r.error === 'code_locked', JSON.stringify(r))
    expect((await stateOf(c2.id)).status === 'in_transit', 'delivered during lock')
  })

  await testCase('D06. a delivery without the code is recorded as not confirmed; damaged needs a note', async () => {
    const need = await deliverAs(driver1.userId, trip.offerId, c4.id, { condition: 'damaged', note: null })
    expect(need.ok === false && need.error === 'note_required', JSON.stringify(need))
    const r = await deliverAs(driver1.userId, trip.offerId, c4.id, { condition: 'damaged', note: 'Two bags torn', code: null })
    expect(r.ok === true && r.code_confirmed === false, JSON.stringify(r))
    const d = await deliveryOf(c4.id)
    expect(d.condition === 'damaged' && d.code_confirmed === false && d.note === 'Two bags torn', JSON.stringify(d))
  })

  await testCase('D07. receiver, condition, version and state are checked as the staff command checks them', async () => {
    const noName = await deliverAs(driver1.userId, trip.offerId, c3.id, { receivedBy: '   ' })
    expect(noName.error === 'invalid_receiver', JSON.stringify(noName))
    const badCond = await deliverAs(driver1.userId, trip.offerId, c3.id, { condition: 'lost' })
    expect(badCond.error === 'invalid_condition', JSON.stringify(badCond))
    const stale = await deliverAs(driver1.userId, trip.offerId, c3.id, { version: 99 })
    expect(stale.error === 'version_conflict' && stale.current_version === 1, JSON.stringify(stale))
    const notTransit = await deliverAs(driver1.userId, trip.offerId, c6.id)
    expect(notTransit.error === 'illegal_transition', JSON.stringify(notTransit))
    const badCode = await deliverAs(driver1.userId, trip.offerId, c3.id, { code: '12a4' })
    expect(badCode.error === 'invalid_code', JSON.stringify(badCode))
  })

  await testCase('D08. a different driver is refused even with the right code; a consignment off the trip is not_found', async () => {
    const code = (await stateOf(c5.id)).delivery_code
    const other = await deliverAs(driver2.userId, trip.offerId, c5.id, { code })
    expect(other.ok === false && other.error === 'not_assigned', JSON.stringify(other))
    const off = await deliverAs(driver1.userId, trip.offerId, c8.id, { code: (await stateOf(c8.id)).delivery_code })
    expect(off.ok === false && off.error === 'not_found', `off-trip: ${JSON.stringify(off)}`)
    expect((await stateOf(c5.id)).status === 'in_transit', 'refused driver still changed the consignment')
  })

  await testCase('D09. an already delivered consignment is refused with already_delivered', async () => {
    const r = await deliverAs(driver1.userId, trip.offerId, c1.id, { code: (await stateOf(c1.id)).delivery_code })
    expect(r.ok === false && r.error === 'already_delivered', JSON.stringify(r))
  })

  await testCase('D10. idempotent replay: same key and driver answers the same; another driver with that key is refused', async () => {
    const key = nx('drv-replay')
    const code = (await stateOf(c7.id)).delivery_code
    const first = await deliverAs(driver1.userId, trip.offerId, c7.id, { code, key })
    expect(first.ok === true && first.replay === undefined, JSON.stringify(first))
    const again = await deliverAs(driver1.userId, trip.offerId, c7.id, { code, key })
    expect(again.ok === true && again.replay === true && again.status === 'delivered' && again.code_confirmed === true, JSON.stringify(again))
    expect((await stateOf(c7.id)).version === 2, 'replay wrote again')
    const foreign = await deliverAs(driver2.userId, otherTrip.offerId, c8.id, { code: (await stateOf(c8.id)).delivery_code, key })
    expect(foreign.ok === false && foreign.error === 'idempotency_key_reused', JSON.stringify(foreign))
  })

  await testCase('D11. the driver role cannot SELECT the code, directly or through either driver RPC', async () => {
    await expectRaises(asUser(driver1.userId, `SELECT delivery_code FROM public.agency_consignments`), 'permission denied')
    await expectRaises(asUser(driver1.userId, `SELECT * FROM public.agency_consignments`), 'permission denied')
    const r = await forJob(driver1.userId, trip.offerId)
    const d = await asUser(driver1.userId, `SELECT public.agency_driver_consignment_deliver($1::uuid, $2::uuid, 0, 'k-probe', 'x', 'good', NULL, NULL) AS r`, [trip.offerId, c2.id])
    expect(!JSON.stringify(r).includes('delivery_code') && !JSON.stringify(d.rows[0].r).includes('delivery_code'), 'driver RPC mentions the code')
  })

  await testCase('D12. anon is denied both driver RPCs', async () => {
    await expectRaises(asAnon(`SELECT public.agency_driver_consignment_for_job($1::uuid)`, [trip.offerId]), 'permission denied')
    await expectRaises(
      asAnon(`SELECT public.agency_driver_consignment_deliver($1::uuid, $2::uuid, 1, 'k', 'x', 'good', NULL, NULL)`, [trip.offerId, c2.id]),
      'permission denied'
    )
  })

  await testCase('D13. a delivered trip offer no longer counts: a new key on a finished offer is not_assigned', async () => {
    const done = await seedTrip(agencyA, route, driver2.driverId, 'delivered', 'd2done')
    const c9 = await attachConsignment({ ...done, agencyId: agencyA, route })
    const r = await deliverAs(driver2.userId, done.offerId, c9.id, { code: (await stateOf(c9.id)).delivery_code })
    expect(r.ok === false && r.error === 'not_assigned', JSON.stringify(r))
  })

  await testCase('D14. the staff command still records delivery unchanged (no driver involved)', async () => {
    const dispatcher = dispatcherA
    const code = (await stateOf(cStaff.id)).delivery_code
    const r = await staffDeliver(dispatcher, cStaff.id, { code })
    expect(r.ok === true && r.status === 'delivered' && r.code_confirmed === true, JSON.stringify(r))
    const d = await deliveryOf(cStaff.id)
    expect(d.recorded_by === dispatcher && d.code_confirmed === true, JSON.stringify(d))
  })

  const passed = results.filter((r) => r.pass).length
  const failed = results.filter((r) => !r.pass)
  console.log(`\n${passed}/${results.length} cases passed`)
  for (const f of failed) console.log(`  FAIL ${f.name} — ${f.detail}`)
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('FAIL:', firstLine(error))
  process.exit(1)
})
