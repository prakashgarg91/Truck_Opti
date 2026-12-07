#!/usr/bin/env node
/**
 * P1 customer booking gaps (gap audit BOOK-7, BOOK-8, BOOK-11, BOOK-12, BOOK-13, BOOK-17) — PGlite battery.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the full supabase/migrations
 * chain and calls the RPCs and table writes the way PostgREST does: `SET ROLE authenticated` (or anon) with
 * `request.jwt.claims`.
 *
 * Contract under test:
 *   BOOK-7  a signed-in client cannot write shipments.status to in_transit or delivered (or insert a shipment
 *           that is not pending). Only the OTP-verified trip flow (SECURITY DEFINER triggers) and admins move a
 *           shipment forward. A direct write to cancelled keeps working (cancel rules stay in the cancel trigger).
 *   BOOK-8  redispatch_shipment ("Find drivers again"): owner only; pending shipment with no driver; at most once
 *           per 10 minutes per shipment (counting the booking's own dispatch); closes this shipment's expired
 *           pending marketplace offers and calls dispatch_job_to_drivers again with the shipment's truck type.
 *           dispatch_job_to_drivers itself keeps the wait, uses the shipment's own truck type, never re-offers to a
 *           driver who declined or whose offer was cancelled, and refuses after 5 re-dispatch rounds.
 *   BOOK-12 shipment_tracking_link gives the owner one random 64-hex token per shipment; public_track_shipment
 *           (anon) answers reference, route, pickup date, status, whether a driver is assigned and a step trail
 *           with times, never ids, names, phones, vehicle numbers, OTPs, weights or money.
 *   BOOK-11 agency_share_code gives an agency (owner or active staff) one short code it can share;
 *           authorize_agency_by_share_code lets the shipment owner authorise that agency by the code (same rules as
 *           authorize_agency_for_shipment) and answers the agency's name only; agency_consented_shipments shows the
 *           consented agency the route, weight, date and truck type it needs to price the job, and nothing more.
 *
 * Evidence class: local DB only (PGlite, single session). No hosted PostgREST behaviour. No live database.
 *
 * Usage:  node scripts/booking_gaps.db.test.mjs   (from the repo root)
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

async function createUser(tag) {
  const id = uid()
  const email = `${tag}-${seq}@example.com`
  await su(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, '{}'::jsonb)`, [id, email])
  await su(`INSERT INTO public.users (id, email) VALUES ($1, $2)`, [id, email])
  return id
}

async function seedDriver(tag, vehicleType = 'tata_407') {
  const userId = await createUser(tag)
  const driverId = uid()
  const phone = `9${String(seq).padStart(9, '0')}`
  const rc = `DL01LC${String(1000 + seq)}`
  await su(
    `INSERT INTO public.drivers (id, user_id, full_name, phone, vehicle_type, rc_number, status, is_online, pan_number)
     VALUES ($1, $2, $3, $4, $5, $6, 'approved', true, 'ABCDE1234F')`,
    [driverId, userId, `${tag} Driver`, phone, vehicleType, rc]
  )
  return { userId, driverId, fullName: `${tag} Driver`, phone, rc }
}

async function seedShipment(customerUserId, tag, vehicleType = 'tata_407') {
  const id = uid()
  await su(
    `INSERT INTO public.shipments
       (id, shipment_id, customer_id, created_by, origin, destination, status, total_weight, estimated_cost,
        vehicle_type, pickup_date, goods_description, estimated_value)
     VALUES ($1, $2, NULL, $3, 'Delhi', 'Jaipur', 'pending', 1200, 18500, $4, '2026-12-12', 'Electronics', 75000)`,
    [id, `P1-${tag}-${seq}`, customerUserId, vehicleType]
  )
  return id
}

const dispatch = async (customerUserId, shipmentId, vehicleType = 'tata_407') =>
  (await asUser(customerUserId, `SELECT public.dispatch_job_to_drivers($1::uuid, $2) AS n`, [shipmentId, vehicleType])).rows[0].n

const offerOf = async (shipmentId, driverId) =>
  (
    await su(
      `SELECT id, status, pickup_otp, delivery_otp FROM public.job_offers
       WHERE shipment_id = $1 AND driver_id = $2 ORDER BY offered_at DESC LIMIT 1`,
      [shipmentId, driverId]
    )
  ).rows[0]

const offersOf = async (shipmentId) =>
  (await su(`SELECT id, driver_id, status FROM public.job_offers WHERE shipment_id = $1 ORDER BY id`, [shipmentId])).rows

const shipmentOf = async (shipmentId) =>
  (
    await su(`SELECT status, driver_name, driver_phone, vehicle_number FROM public.shipments WHERE id = $1`, [shipmentId])
  ).rows[0]

const driverOf = async (driverId) =>
  (await su(`SELECT active_job_id FROM public.drivers WHERE id = $1`, [driverId])).rows[0]

const accept = (driver, offerId) =>
  asUser(driver.userId, `SELECT * FROM public.respond_to_job_offer($1::uuid, true, NULL)`, [offerId])

const progress = async (driver, offerId, status, extra = {}) =>
  (
    await asUser(
      driver.userId,
      `SELECT * FROM public.persist_driver_job_offer_progress($1::uuid, $2, $3::jsonb)`,
      [offerId, status, JSON.stringify(extra)]
    )
  ).rows[0]

const cancel = async (userId, shipmentId) =>
  (await asUser(userId, `SELECT public.cancel_shipment($1::uuid) AS r`, [shipmentId])).rows[0].r

const tracking = async (userId, shipmentId) =>
  (await asUser(userId, `SELECT * FROM public.get_shipment_job_offer_tracking($1::uuid)`, [shipmentId])).rows

async function main() {
  await db.exec(BOOTSTRAP)
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
  for (const file of files) {
    try {
      await db.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'))
    } catch (error) {
      console.error(`FAIL: migration ${file}: ${firstLine(error)}`)
      process.exit(1)
    }
  }
  record('0. migration chain replays', true, `${files.length} files, last=${files[files.length - 1]}`)

  const customer = await createUser('customer')
  const d1 = await seedDriver('Asha')

  // ---------------------------------------------------------------------------------------------
  // BOOK-7: only the OTP trip flow (or an admin) moves a shipment forward
  // ---------------------------------------------------------------------------------------------
  await testCase('S1. the customer cannot mark their own shipment delivered with a direct write', async () => {
    const s = await seedShipment(customer, 'S1')
    await expectRaises(
      asUser(customer, `UPDATE public.shipments SET status = 'delivered' WHERE id = $1`, [s]),
      'delivery flow'
    )
    expect((await shipmentOf(s)).status === 'pending', 'must stay pending')
  })

  await testCase('S2. the customer cannot move their shipment to in_transit with a direct write', async () => {
    const s = await seedShipment(customer, 'S2')
    await expectRaises(
      asUser(customer, `UPDATE public.shipments SET status = 'in_transit' WHERE id = $1`, [s]),
      'delivery flow'
    )
    expect((await shipmentOf(s)).status === 'pending', 'must stay pending')
  })

  await testCase('S3. the customer cannot move an in-transit shipment to delivered or back to pending', async () => {
    const s = await seedShipment(customer, 'S3')
    await su(`UPDATE public.shipments SET status = 'in_transit' WHERE id = $1`, [s])
    await expectRaises(asUser(customer, `UPDATE public.shipments SET status = 'delivered' WHERE id = $1`, [s]), 'delivery flow')
    await expectRaises(asUser(customer, `UPDATE public.shipments SET status = 'pending' WHERE id = $1`, [s]), 'delivery flow')
    expect((await shipmentOf(s)).status === 'in_transit', 'must stay in_transit')
  })

  await testCase('S4. a direct booking insert must start pending', async () => {
    await expectRaises(
      asUser(
        customer,
        `INSERT INTO public.shipments (shipment_id, created_by, origin, destination, status)
         VALUES ('S4-x', $1, 'Delhi', 'Agra', 'delivered')`,
        [customer]
      ),
      'delivery flow'
    )
    const r = await asUser(
      customer,
      `INSERT INTO public.shipments (shipment_id, created_by, origin, destination, status)
       VALUES ('S4-ok', $1, 'Delhi', 'Agra', 'pending') RETURNING status`,
      [customer]
    )
    expect(r.rows[0].status === 'pending', JSON.stringify(r.rows))
  })

  await testCase('S5. the customer can still cancel a pending shipment and edit its other fields', async () => {
    const s = await seedShipment(customer, 'S5')
    await asUser(customer, `UPDATE public.shipments SET goods_description = 'Fans' WHERE id = $1`, [s])
    await asUser(customer, `UPDATE public.shipments SET status = 'cancelled' WHERE id = $1`, [s])
    const row = (await su(`SELECT status, goods_description FROM public.shipments WHERE id = $1`, [s])).rows[0]
    expect(row.status === 'cancelled' && row.goods_description === 'Fans', JSON.stringify(row))
  })

  await testCase('S6. the OTP trip flow still moves the shipment to in_transit and delivered', async () => {
    const s = await seedShipment(customer, 'S6')
    await dispatch(customer, s)
    const o = await offerOf(s, d1.driverId)
    await accept(d1, o.id)
    await progress(d1, o.id, 'pickup_arrived')
    const started = await progress(d1, o.id, 'in_transit', { pickup_otp: o.pickup_otp })
    expect(started.result_code === 'OK', JSON.stringify(started))
    expect((await shipmentOf(s)).status === 'in_transit', 'in_transit after pickup OTP')
    await progress(d1, o.id, 'delivery_arrived')
    const done = await progress(d1, o.id, 'delivered', { delivery_otp: o.delivery_otp })
    expect(done.result_code === 'OK', JSON.stringify(done))
    expect((await shipmentOf(s)).status === 'delivered', 'delivered after delivery OTP')
  })

  await testCase('S7. the service role (admin edge functions) can still correct a shipment status', async () => {
    const s = await seedShipment(customer, 'S7')
    await db.exec('RESET ROLE')
    await db.query(`SELECT set_config('request.jwt.claims', '{}', false)`)
    await db.exec('SET ROLE service_role')
    try {
      await db.query(`UPDATE public.shipments SET status = 'delivered' WHERE id = $1`, [s])
    } finally {
      await db.exec('RESET ROLE')
    }
    expect((await shipmentOf(s)).status === 'delivered', 'service_role write applies')
  })

  // ---------------------------------------------------------------------------------------------
  // BOOK-8: "Find drivers again" (redispatch_shipment), rate-limited, backed by dispatch_job_to_drivers
  // ---------------------------------------------------------------------------------------------
  const stranger = await createUser('stranger')
  const d2 = await seedDriver('Bilal')
  const redispatch = async (userId, shipmentId) =>
    (await asUser(userId, `SELECT public.redispatch_shipment($1::uuid) AS r`, [shipmentId])).rows[0].r
  const ageOffers = (shipmentId) =>
    su(
      `UPDATE public.job_offers SET offered_at = now() - interval '2 hours', expires_at = now() - interval '1 hour'
       WHERE shipment_id = $1`,
      [shipmentId]
    )
  const ageAttempts = (shipmentId) =>
    su(`UPDATE public.shipment_dispatch_attempts SET created_at = now() - interval '2 hours' WHERE shipment_id = $1`, [shipmentId])

  const r1 = await seedShipment(customer, 'R1')
  await testCase('R1. finding drivers again right after booking is refused with a wait time', async () => {
    const n = await dispatch(customer, r1)
    expect(n >= 2, `expected the booking to notify the drivers, got ${n}`)
    const r = await redispatch(customer, r1)
    expect(r.ok === false && r.error === 'too_soon', JSON.stringify(r))
    expect(r.retry_after_seconds > 0 && r.retry_after_seconds <= 600, JSON.stringify(r))
  })

  await testCase('R2. after the offers expired, it closes them and notifies the drivers again', async () => {
    await ageOffers(r1)
    await ageAttempts(r1) // the booking's own dispatch is logged too (20261211024000)
    const before = (await offersOf(r1)).length
    const r = await redispatch(customer, r1)
    expect(r.ok === true && r.notified === before, JSON.stringify(r))
    const offers = await su(
      `SELECT status, expires_at > now() AS live FROM public.job_offers WHERE shipment_id = $1 ORDER BY offered_at`,
      [r1]
    )
    const expired = offers.rows.filter((o) => o.status === 'expired').length
    const fresh = offers.rows.filter((o) => o.status === 'pending' && o.live).length
    expect(expired === before && fresh === before, JSON.stringify(offers.rows))
  })

  await testCase('R3. a second try within the wait is refused and creates no offers', async () => {
    const before = (await offersOf(r1)).length
    const r = await redispatch(customer, r1)
    expect(r.ok === false && r.error === 'too_soon', JSON.stringify(r))
    expect((await offersOf(r1)).length === before, 'no new offers')
  })

  await testCase('R4. another user cannot find drivers for a shipment they do not own', async () => {
    await expectRaises(redispatch(stranger, r1), 'access denied')
  })

  await testCase('R5. a shipment that already has a driver is not re-sent', async () => {
    const s = await seedShipment(customer, 'R5')
    await dispatch(customer, s)
    await accept(d1, (await offerOf(s, d1.driverId)).id)
    await ageOffers(s)
    const r = await redispatch(customer, s)
    expect(r.ok === false && r.error === 'has_driver', JSON.stringify(r))
  })

  await testCase('R6. a cancelled shipment is not re-sent', async () => {
    const s = await seedShipment(customer, 'R6')
    await cancel(customer, s)
    const r = await redispatch(customer, s)
    expect(r.ok === false && r.error === 'not_open', JSON.stringify(r))
  })

  await testCase('R7. with no driver of that type it answers notified 0, then waits before the next try', async () => {
    const s = await seedShipment(customer, 'R7', 'volvo_40ft')
    const first = await redispatch(customer, s)
    expect(first.ok === true && first.notified === 0, JSON.stringify(first))
    const second = await redispatch(customer, s)
    expect(second.ok === false && second.error === 'too_soon', JSON.stringify(second))
    await ageAttempts(s)
    const third = await redispatch(customer, s)
    expect(third.ok === true && third.notified === 0, JSON.stringify(third))
  })

  await testCase('R8. anon cannot call redispatch_shipment; clients cannot read or write the attempt log', async () => {
    await db.exec('RESET ROLE')
    await db.query(`SELECT set_config('request.jwt.claims', '{}', false)`)
    await db.exec('SET ROLE anon')
    try {
      await expectRaises(db.query(`SELECT public.redispatch_shipment($1::uuid)`, [r1]), 'permission denied')
    } finally {
      await db.exec('RESET ROLE')
    }
    await expectRaises(asUser(customer, `SELECT * FROM public.shipment_dispatch_attempts`), 'permission denied')
    await expectRaises(
      asUser(customer, `DELETE FROM public.shipment_dispatch_attempts WHERE shipment_id = $1`, [r1]),
      'permission denied'
    )
  })

  // ---------------------------------------------------------------------------------------------
  // BOOK-8 review: dispatch_job_to_drivers cannot bypass the wait, the truck type or the round cap;
  // drivers who said no are not asked again.
  // ---------------------------------------------------------------------------------------------
  const ageAll = async (shipmentId) => {
    await ageOffers(shipmentId)
    await ageAttempts(shipmentId)
  }
  const decline = (driver, offerId) =>
    asUser(driver.userId, `SELECT * FROM public.respond_to_job_offer($1::uuid, false, 'busy')`, [offerId])
  const tataDrivers = Number(
    (await su(`SELECT count(*)::int AS n FROM public.drivers WHERE status = 'approved' AND vehicle_type = 'tata_407'`)).rows[0].n
  )

  await testCase('R9. calling dispatch_job_to_drivers again right after booking is refused and adds no offers', async () => {
    const s = await seedShipment(customer, 'R9')
    expect((await dispatch(customer, s)) === tataDrivers, 'booking dispatch notifies every tata_407 driver')
    const before = (await offersOf(s)).length
    await expectRaises(dispatch(customer, s), 'Drivers were just contacted')
    expect((await offersOf(s)).length === before, 'no new offers')
  })

  await testCase('R10. dispatch_job_to_drivers uses the shipment truck type, not the one the caller passes', async () => {
    const other = await seedDriver('Chetan', 'eicher_19ft')
    const s = await seedShipment(customer, 'R10')
    const n = await dispatch(customer, s, 'eicher_19ft')
    expect(n === tataDrivers, `expected ${tataDrivers} tata_407 drivers, got ${n}`)
    expect(!(await offerOf(s, other.driverId)), 'eicher driver got an offer for a tata_407 load')
  })

  await testCase('R11. a direct re-dispatch after the wait counts as a round and starts a new wait', async () => {
    const s = await seedShipment(customer, 'R11')
    await dispatch(customer, s)
    await ageAll(s)
    await dispatch(customer, s)
    const r = await redispatch(customer, s)
    expect(r.ok === false && r.error === 'too_soon', JSON.stringify(r))
  })

  await testCase('R12. a driver who declined, or whose offer was cancelled, is not sent the shipment again', async () => {
    const s = await seedShipment(customer, 'R12')
    await dispatch(customer, s)
    await decline(d1, (await offerOf(s, d1.driverId)).id)
    await su(`UPDATE public.job_offers SET status = 'cancelled' WHERE shipment_id = $1 AND driver_id = $2`, [s, d2.driverId])
    await ageAll(s)
    const r = await redispatch(customer, s)
    expect(r.ok === true && r.notified === tataDrivers - 2, JSON.stringify(r))
    const mine = (await offersOf(s)).filter((o) => o.driver_id === d1.driverId || o.driver_id === d2.driverId)
    expect(mine.length === 2 && mine.every((o) => o.status === 'declined' || o.status === 'cancelled'), JSON.stringify(mine))
  })

  await testCase('R13. after 5 rounds of finding drivers again, both paths refuse with a clear error', async () => {
    const s = await seedShipment(customer, 'R13')
    await dispatch(customer, s)
    for (let i = 1; i <= 5; i++) {
      await ageAll(s)
      const r = await redispatch(customer, s)
      expect(r.ok === true, `round ${i}: ${JSON.stringify(r)}`)
    }
    await ageAll(s)
    const before = (await offersOf(s)).length
    const r = await redispatch(customer, s)
    expect(r.ok === false && r.error === 'too_many_rounds', JSON.stringify(r))
    await expectRaises(dispatch(customer, s), 'searched for drivers 5 times')
    expect((await offersOf(s)).length === before, 'no new offers after the cap')
  })

  // ---------------------------------------------------------------------------------------------
  // BOOK-12: a shared tracking link works signed out and shows only safe fields
  // ---------------------------------------------------------------------------------------------
  const linkOf = async (userId, shipmentId) =>
    (await asUser(userId, `SELECT public.shipment_tracking_link($1::uuid) AS r`, [shipmentId])).rows[0].r
  const asAnon = async (sql, params = []) => {
    await db.exec('RESET ROLE')
    await db.query(`SELECT set_config('request.jwt.claims', '{}', false)`)
    await db.exec('SET ROLE anon')
    try {
      return await db.query(sql, params)
    } finally {
      await db.exec('RESET ROLE')
    }
  }
  const publicTrack = async (token) => (await asAnon(`SELECT public.public_track_shipment($1) AS r`, [token])).rows[0].r

  const t1 = await seedShipment(customer, 'T1')
  let t1Token
  await testCase('T1. the owner gets one stable 64-hex tracking token per shipment', async () => {
    const a = await linkOf(customer, t1)
    const b = await linkOf(customer, t1)
    expect(a.ok === true && /^[0-9a-f]{64}$/.test(a.tracking_token), JSON.stringify(a))
    expect(a.tracking_token === b.tracking_token, 'same token on a second call')
    t1Token = a.tracking_token
  })

  await testCase('T2. another user cannot get the link of a shipment they do not own', async () => {
    const r = await linkOf(stranger, t1)
    expect(r.ok === false && r.error === 'not_found', JSON.stringify(r))
  })

  await testCase('T3. signed out, the link shows the reference, route, status and trail only', async () => {
    const r = await publicTrack(t1Token)
    expect(r.ok === true && r.status === 'pending' && r.origin === 'Delhi' && r.destination === 'Jaipur', JSON.stringify(r))
    expect(typeof r.reference === 'string' && r.reference.startsWith('P1-T1'), JSON.stringify(r))
    expect(r.driver_assigned === false, JSON.stringify(r))
    const keys = Object.keys(r).sort().join(',')
    expect(
      keys === 'destination,driver_assigned,events,ok,origin,pickup_date,reference,status,updated_at',
      `unexpected fields: ${keys}`
    )
    const text = JSON.stringify(r)
    for (const secret of ['75000', '18500', 'Electronics', t1, customer]) {
      expect(!text.includes(secret), `must not reveal ${secret}: ${text}`)
    }
  })

  await testCase('T4. the trail follows the trip and never shows the driver, phone, vehicle or OTPs', async () => {
    await dispatch(customer, t1)
    const o = await offerOf(t1, d2.driverId)
    await accept(d2, o.id)
    await progress(d2, o.id, 'pickup_arrived')
    await progress(d2, o.id, 'in_transit', { pickup_otp: o.pickup_otp })
    const r = await publicTrack(t1Token)
    expect(r.ok === true && r.status === 'in_transit' && r.driver_assigned === true, JSON.stringify(r))
    const steps = r.events.map((e) => e.status).join(',')
    expect(steps === 'booked,driver_assigned,in_transit', steps)
    const text = JSON.stringify(r)
    for (const secret of [d2.fullName, d2.phone, d2.rc, o.pickup_otp, o.delivery_otp]) {
      expect(!text.includes(secret), `must not reveal ${secret}: ${text}`)
    }
  })

  await testCase('T5. an unknown, malformed or empty token answers not_found', async () => {
    for (const token of ['ab'.repeat(32), 'xyz', '', null]) {
      const r = (await asAnon(`SELECT public.public_track_shipment($1) AS r`, [token])).rows[0].r
      expect(r.ok === false && r.error === 'not_found', `${token}: ${JSON.stringify(r)}`)
    }
  })

  await testCase('T6. clients cannot read the token table, and anon cannot mint a link', async () => {
    await expectRaises(asUser(customer, `SELECT token FROM public.shipment_tracking_links`), 'permission denied')
    await expectRaises(asAnon(`SELECT public.shipment_tracking_link($1::uuid)`, [t1]), 'permission denied')
  })


  // ---------------------------------------------------------------------------------------------
  // BOOK-11: the customer authorises an agency by a code the agency can share
  // ---------------------------------------------------------------------------------------------
  async function seedAgency(tag, status = 'approved') {
    const ownerId = await createUser(`${tag}-owner`)
    const agencyId = uid()
    await su(
      `INSERT INTO public.transport_agencies (id, user_id, company_name, city, status, gstin, pan_number)
       VALUES ($1, $2, $3, 'Delhi', $4, $5, $6)`,
      [agencyId, ownerId, `${tag} Transport Pvt Ltd`, status, `07ABCDE${1000 + seq}A1Z5`, `ABCDE${4000 + seq}Q`]
    )
    return { ownerId, agencyId, name: `${tag} Transport Pvt Ltd` }
  }
  const shareCode = async (userId) => (await asUser(userId, `SELECT public.agency_share_code() AS r`)).rows[0].r
  const authByCode = async (userId, shipmentId, code) =>
    (await asUser(userId, `SELECT public.authorize_agency_by_share_code($1::uuid, $2) AS r`, [shipmentId, code])).rows[0].r
  const consented = async (userId) => (await asUser(userId, `SELECT * FROM public.agency_consented_shipments()`)).rows

  const alpha = await seedAgency('Alpha')
  const beta = await seedAgency('Beta')

  await testCase('A1. an agency owner gets one stable share code', async () => {
    const first = await shareCode(alpha.ownerId)
    const again = await shareCode(alpha.ownerId)
    expect(first.ok === true, `expected ok, got ${JSON.stringify(first)}`)
    expect(/^[2-9A-HJ-NP-Z]{8}$/.test(first.code), `bad code ${first.code}`)
    expect(again.code === first.code, 'code changed between calls')
    const other = await shareCode(beta.ownerId)
    expect(other.code !== first.code, 'two agencies share a code')
  })

  await testCase('A2. active staff of the agency see the same code; a customer has none', async () => {
    const staff = await createUser('alpha-staff')
    await su(
      `INSERT INTO public.agency_memberships (id, agency_id, user_id, scope, status) VALUES ($1, $2, $3, 'dispatcher', 'active')`,
      [uid(), alpha.agencyId, staff]
    )
    const mine = await shareCode(staff)
    expect(mine.code === (await shareCode(alpha.ownerId)).code, 'staff saw another code')
    const none = await shareCode(customer)
    expect(none.ok === false && none.error === 'not_an_agency', `customer got ${JSON.stringify(none)}`)
  })

  await testCase('A3. the owner authorises an agency by code (any case, spaces) and sees only its name', async () => {
    const s = await seedShipment(customer, 'A3')
    const code = (await shareCode(alpha.ownerId)).code
    const typed = ` ${code.slice(0, 4).toLowerCase()} ${code.slice(4)} `
    const r = await authByCode(customer, s, typed)
    expect(r.state === 'granted', `expected granted, got ${JSON.stringify(r)}`)
    expect(r.agency_name === alpha.name, `name ${r.agency_name}`)
    expect(!JSON.stringify(r).includes(alpha.agencyId), 'answer leaks the agency id')
    expect(!JSON.stringify(r).includes(alpha.ownerId), 'answer leaks the owner id')
    const again = await authByCode(customer, s, code)
    expect(again.state === 'already_active', `replay gave ${JSON.stringify(again)}`)
    const row = (await su(`SELECT agency_id, granted_by FROM public.shipment_agency_consents WHERE shipment_id = $1`, [s])).rows
    expect(row.length === 1 && row[0].agency_id === alpha.agencyId && row[0].granted_by === customer, 'consent row wrong')
  })

  await testCase('A4. an unknown code, another user\'s shipment, an unapproved agency and self-grant are refused', async () => {
    const s = await seedShipment(customer, 'A4')
    await expectRaises(authByCode(customer, s, 'ZZZZZZZZ'), 'No agency has this code')
    await expectRaises(authByCode(stranger, s, (await shareCode(alpha.ownerId)).code), 'Shipment not found or access denied')
    // A non-owner learns nothing about codes: the ownership check comes first.
    await expectRaises(authByCode(stranger, s, 'ZZZZZZZZ'), 'Shipment not found or access denied')
    const gamma = await seedAgency('Gamma', 'pending')
    const gammaCode = (await shareCode(gamma.ownerId)).code
    await expectRaises(authByCode(customer, s, gammaCode), 'Agency approval is required')
    const own = await seedShipment(alpha.ownerId, 'A4self')
    await expectRaises(authByCode(alpha.ownerId, own, (await shareCode(alpha.ownerId)).code), 'cannot grant itself')
  })

  await testCase('A5. the consented agency sees route, weight, date and truck type, and nothing private', async () => {
    const s = await seedShipment(customer, 'A5')
    await authByCode(customer, s, (await shareCode(alpha.ownerId)).code)
    const rows = await consented(alpha.ownerId)
    const row = rows.find((r) => r.shipment_id === s)
    expect(row, 'consented shipment missing')
    expect(row.origin === 'Delhi' && row.destination === 'Jaipur', 'route missing')
    expect(Number(row.total_weight) === 1200 && row.vehicle_type === 'tata_407', 'weight/truck missing')
    expect(String(row.pickup_date).length > 0 && row.status === 'pending', 'date/status missing')
    const keys = Object.keys(row).sort().join(',')
    expect(
      keys === 'destination,granted_at,origin,pickup_date,reference,shipment_id,status,total_weight,vehicle_type',
      `unexpected columns ${keys}`
    )
    const text = JSON.stringify(rows)
    for (const secret of ['75000', '18500', 'Electronics', customer]) {
      expect(!text.includes(secret), `agency sees ${secret}`)
    }
  })

  await testCase('A6. another agency, a revoked consent and a customer see none of it', async () => {
    const s = await seedShipment(customer, 'A6')
    await authByCode(customer, s, (await shareCode(alpha.ownerId)).code)
    expect(!(await consented(beta.ownerId)).some((r) => r.shipment_id === s), 'beta sees alpha consent')
    expect((await consented(customer)).length === 0, 'customer sees agency list')
    await asUser(customer, `SELECT public.revoke_agency_for_shipment($1::uuid, $2::uuid)`, [s, alpha.agencyId])
    expect(!(await consented(alpha.ownerId)).some((r) => r.shipment_id === s), 'revoked consent still listed')
  })

  await testCase('A7. clients cannot read the code table; anon cannot call the code functions', async () => {
    await expectRaises(asUser(customer, `SELECT * FROM public.agency_share_codes`), 'permission denied')
    await expectRaises(asAnon(`SELECT public.agency_share_code()`), 'permission denied')
    await expectRaises(asAnon(`SELECT public.authorize_agency_by_share_code(gen_random_uuid(), 'ABCDEFGH')`), 'permission denied')
    await expectRaises(asAnon(`SELECT * FROM public.agency_consented_shipments()`), 'permission denied')
  })

  await testCase('A8. OPS-6: a shipment with this agency\'s job and the agency\'s own load-plan loads are not listed', async () => {
    const jobbed = await seedShipment(customer, 'A8job')
    const code = (await shareCode(alpha.ownerId)).code
    await authByCode(customer, jobbed, code)
    await authByCode(customer, jobbed, (await shareCode(beta.ownerId)).code)
    expect((await consented(alpha.ownerId)).some((r) => r.shipment_id === jobbed), 'consent missing before the job')
    await su(
      `INSERT INTO public.agency_jobs (agency_id, shipment_id, fare, status) VALUES ($1, $2, 1500, 'pending')`,
      [alpha.agencyId, jobbed]
    )
    expect(!(await consented(alpha.ownerId)).some((r) => r.shipment_id === jobbed), 'shipment with a job still listed')
    expect((await consented(beta.ownerId)).some((r) => r.shipment_id === jobbed), 'another agency lost its open consent')
    const own = await seedShipment(customer, 'A8own')
    await su(
      `INSERT INTO public.shipment_agency_consents (shipment_id, agency_id, granted_by, granted_via) VALUES ($1, $2, $3, 'agency_own_load')`,
      [own, alpha.agencyId, alpha.ownerId]
    )
    expect(!(await consented(alpha.ownerId)).some((r) => r.shipment_id === own), 'own load-plan load listed')
  })

  // @@MORE@@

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
