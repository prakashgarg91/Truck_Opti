#!/usr/bin/env node
/**
 * P0 customer shipment lifecycle (gap audit BOOK-3, BOOK-4, BOOK-5, BOOK-6 and OPS-3) — PGlite battery.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the full
 * supabase/migrations chain and calls the RPCs the way PostgREST does: `SET ROLE authenticated` with
 * `request.jwt.claims`. PGlite is one session, so a true two-connection race cannot run here; the
 * second accept is replayed after the first commits, which is exactly what the shipment row lock makes
 * every real race look like.
 *
 * Contract under test:
 *   BOOK-3  one driver wins a broadcast shipment. The first accept takes the shipment; every other
 *           pending offer for it is cancelled in the same transaction; a second accept fails with
 *           "already been accepted by another driver"; the database refuses a second taken offer on the
 *           same shipment; dispatching again after acceptance is refused.
 *   BOOK-4  cancel_shipment cancels pending and accepted offers, frees the accepted driver, cancels the
 *           linked agency job, is idempotent, refuses once the trip has started (pickup reached), and
 *           refuses callers who do not own the shipment. A direct status write to 'cancelled' (the old
 *           frontend path) closes offers too. A delivered trip event never turns a cancelled shipment
 *           into delivered, and a driver cannot advance a trip on a cancelled shipment: a step on an offer
 *           left live by a cancel made before this release closes the offer, frees the driver and replies
 *           result_code SHIPMENT_CANCELLED. A direct status write also cancels a linked agency job that has
 *           not started, and is refused while that agency job is in transit.
 *   BOOK-5  when the accepted driver starts the journey (persist_driver_job_offer_progress -> in_transit)
 *           the shipment moves to in_transit and gets driver_name, driver_phone and vehicle_number.
 *   OPS-3   the linked agency job moves to in_transit when its driver reaches pickup or starts the trip; an
 *           agency job on the same shipment that the trip's offer is not linked to never moves.
 *   BOOK-6  get_shipment_job_offer_tracking returns the accepted offer (and its OTP) only, never a
 *           pending offer of another driver, and nothing while every offer is still pending.
 *
 * Evidence class: local DB only (PGlite, single session). No hosted PostgREST behaviour. No live database.
 *
 * Usage:  node scripts/shipment_lifecycle.db.test.mjs   (from the repo root)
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
    [id, `P0-${tag}-${seq}`, customerUserId, vehicleType]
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
  const stranger = await createUser('stranger')
  const d1 = await seedDriver('Asha')
  const d2 = await seedDriver('Bilal')
  const d3 = await seedDriver('Chetan')

  // ---------------------------------------------------------------------------------------------
  // BOOK-3: one driver wins
  // ---------------------------------------------------------------------------------------------
  const s1 = await seedShipment(customer, 'race')
  let s1Offers
  await testCase('A1. dispatch broadcasts one pending offer to each eligible driver', async () => {
    const n = await dispatch(customer, s1)
    expect(n === 3, `expected 3 offers, got ${n}`)
    s1Offers = { o1: await offerOf(s1, d1.driverId), o2: await offerOf(s1, d2.driverId), o3: await offerOf(s1, d3.driverId) }
    expect([s1Offers.o1, s1Offers.o2, s1Offers.o3].every((o) => o && o.status === 'pending'), JSON.stringify(s1Offers))
  })

  await testCase('B1. tracking returns no offer (and no OTP) while every offer is still pending', async () => {
    const r = await tracking(customer, s1)
    expect(r.length === 0, `expected no row before acceptance, got ${JSON.stringify(r)}`)
  })

  await testCase('A2. the first accept wins and cancels every other pending offer in the same transaction', async () => {
    const r = (await accept(d1, s1Offers.o1.id)).rows[0]
    expect(r.offer_status === 'accepted' && r.active_job_id === s1Offers.o1.id, JSON.stringify(r))
    const offers = await offersOf(s1)
    const byDriver = Object.fromEntries(offers.map((o) => [o.driver_id, o.status]))
    expect(byDriver[d1.driverId] === 'accepted', JSON.stringify(byDriver))
    expect(byDriver[d2.driverId] === 'cancelled' && byDriver[d3.driverId] === 'cancelled', JSON.stringify(byDriver))
  })

  await testCase('A3. a second accept on the same shipment fails with a clear error and changes nothing', async () => {
    await expectRaises(accept(d2, s1Offers.o2.id), 'already been accepted by another driver')
    expect((await driverOf(d2.driverId)).active_job_id === null, 'loser must not get an active job')
    const taken = (await offersOf(s1)).filter((o) => !['pending', 'declined', 'expired', 'cancelled'].includes(o.status))
    expect(taken.length === 1 && taken[0].driver_id === d1.driverId, JSON.stringify(taken))
  })

  await testCase('A4. the database refuses a second taken offer on one shipment (unique live-trip index)', async () => {
    await expectRaises(su(`UPDATE public.job_offers SET status = 'accepted' WHERE id = $1`, [s1Offers.o3.id]), 'duplicate key')
  })

  await testCase('A5. dispatching again after a driver accepted is refused', async () => {
    await expectRaises(dispatch(customer, s1), 'already has a driver')
  })

  await testCase('A6. acceptance shows the assigned driver on the shipment (still pending until pickup)', async () => {
    const s = await shipmentOf(s1)
    expect(s.status === 'pending', `status ${s.status}`)
    expect(s.driver_name === d1.fullName && s.driver_phone === d1.phone && s.vehicle_number === d1.rc, JSON.stringify(s))
  })

  // ---------------------------------------------------------------------------------------------
  // BOOK-6: tracking returns the accepted offer's OTP only
  // ---------------------------------------------------------------------------------------------
  await testCase('B2. tracking returns the accepted offer and its pickup OTP, never another driver\'s', async () => {
    // A pending offer of another driver with a newer offered_at must not win the ordering.
    await su(
      `INSERT INTO public.job_offers (shipment_id, driver_id, offered_at, expires_at, status)
       VALUES ($1, $2, now() + interval '5 minutes', now() + interval '1 hour', 'pending')`,
      [s1, d3.driverId]
    )
    const r = await tracking(customer, s1)
    const accepted = await offerOf(s1, d1.driverId)
    expect(r.length === 1, `expected one row, got ${r.length}`)
    expect(r[0].id === accepted.id && r[0].status === 'accepted', JSON.stringify(r[0]))
    expect(r[0].pickup_otp === accepted.pickup_otp, 'OTP must be the accepted offer\'s')
    await su(`UPDATE public.job_offers SET status = 'cancelled' WHERE shipment_id = $1 AND status = 'pending'`, [s1])
  })

  await testCase('B3. a stranger cannot read the tracking row', async () => {
    await expectRaises(tracking(stranger, s1), 'Access denied')
  })

  // ---------------------------------------------------------------------------------------------
  // BOOK-5: trip start sets in_transit and the driver fields
  // ---------------------------------------------------------------------------------------------
  await testCase('C1. reaching pickup keeps the shipment pending; cancel is now refused (trip started)', async () => {
    const r = await progress(d1, s1Offers.o1.id, 'pickup_arrived')
    expect(r.result_code === 'OK' && r.status === 'pickup_arrived', JSON.stringify(r))
    const c = await cancel(customer, s1)
    expect(c.ok === false && c.error === 'trip_started', JSON.stringify(c))
    expect((await shipmentOf(s1)).status === 'pending', 'cancel refusal must change nothing')
  })

  await testCase('C2. starting the journey (pickup OTP) moves the shipment to in_transit with the driver fields', async () => {
    // Clear the fields so the copy at trip start is proven on its own.
    await su(`UPDATE public.shipments SET driver_name = NULL, driver_phone = NULL, vehicle_number = NULL WHERE id = $1`, [s1])
    const otp = (await offerOf(s1, d1.driverId)).pickup_otp
    const r = await progress(d1, s1Offers.o1.id, 'in_transit', { pickup_otp: otp })
    expect(r.result_code === 'OK' && r.status === 'in_transit', JSON.stringify(r))
    const s = await shipmentOf(s1)
    expect(s.status === 'in_transit', `status ${s.status}`)
    expect(s.driver_name === d1.fullName && s.driver_phone === d1.phone && s.vehicle_number === d1.rc, JSON.stringify(s))
  })

  await testCase('C3. a wrong pickup OTP does not move the shipment', async () => {
    const s = await seedShipment(customer, 'wrongotp')
    await dispatch(customer, s)
    const o = await offerOf(s, d2.driverId)
    await accept(d2, o.id)
    await progress(d2, o.id, 'pickup_arrived')
    const wrong = String((Number(o.pickup_otp) + 1) % 10000).padStart(4, '0')
    const r = await progress(d2, o.id, 'in_transit', { pickup_otp: wrong })
    expect(r.result_code === 'OTP_INCORRECT', JSON.stringify(r))
    expect((await shipmentOf(s)).status === 'pending', 'shipment must stay pending')
  })

  await testCase('C4. cancel is refused while in transit and the shipment stays in_transit', async () => {
    const c = await cancel(customer, s1)
    expect(c.ok === false && c.error === 'trip_started', JSON.stringify(c))
    expect((await shipmentOf(s1)).status === 'in_transit', 'must stay in_transit')
  })

  await testCase('C5. a direct status write to cancelled on a started trip is refused too', async () => {
    await expectRaises(
      asUser(customer, `UPDATE public.shipments SET status = 'cancelled' WHERE id = $1`, [s1]),
      'trip has already started'
    )
    expect((await shipmentOf(s1)).status === 'in_transit', 'must stay in_transit')
  })

  // OPS-3: the linked agency job follows the trip.
  await testCase('C6. OPS-3: the linked agency job moves to in_transit at pickup and the shipment at journey start', async () => {
    const owner = await createUser('agency-owner')
    const agencyId = uid()
    await su(
      `INSERT INTO public.transport_agencies (id, user_id, company_name, city, status, gstin, pan_number, contact_phone)
       VALUES ($1, $2, 'Ops3 Transport Pvt Ltd', 'Delhi', 'approved', '07ABCDE1234A1Z5', 'ABCDE4321Q', '9999999999')`,
      [agencyId, owner]
    )
    const d5 = await seedDriver('Esha', 'eicher_14ft')
    await su(
      `INSERT INTO public.agency_driver_employment (id, agency_id, driver_id, licence_number, licence_class, licence_expiry, status)
       VALUES ($1, $2, $3, 'DL-OPS3-1', 'HGV', '2030-01-01', 'active')`,
      [uid(), agencyId, d5.driverId]
    )
    const truckId = uid()
    await su(
      `INSERT INTO public.agency_trucks (id, agency_id, vehicle_type, rc_number) VALUES ($1, $2, 'eicher_14ft', 'HR55AG7777')`,
      [truckId, agencyId]
    )
    const s = await seedShipment(customer, 'agency', 'eicher_14ft')
    const jobId = uid()
    await su(
      `INSERT INTO public.agency_jobs (id, agency_id, shipment_id, fare, status, driver_id, truck_id)
       VALUES ($1, $2, $3, 15000, 'accepted', $4, $5)`,
      [jobId, agencyId, s, d5.driverId, truckId]
    )
    const offerId = uid()
    await su(
      `INSERT INTO public.job_offers (id, shipment_id, driver_id, expires_at, status, agency_job_id)
       VALUES ($1, $2, $3, now() + interval '1 day', 'pending', $4)`,
      [offerId, s, d5.driverId, jobId]
    )
    await accept(d5, offerId)
    await progress(d5, offerId, 'pickup_arrived')
    const job = (await su(`SELECT status FROM public.agency_jobs WHERE id = $1`, [jobId])).rows[0]
    expect(job.status === 'in_transit', `agency job status ${job.status}`)
    const otp = (await offerOf(s, d5.driverId)).pickup_otp
    await progress(d5, offerId, 'in_transit', { pickup_otp: otp })
    const sh = await shipmentOf(s)
    expect(sh.status === 'in_transit' && sh.driver_name === d5.fullName, JSON.stringify(sh))
    expect(sh.vehicle_number === 'HR55AG7777', `agency truck number expected, got ${sh.vehicle_number}`)
  })

  await testCase('C7. a marketplace driver\'s pickup does not move an unrelated agency job on the same shipment', async () => {
    const owner = await createUser('agency-owner-3')
    const agencyId = uid()
    await su(
      `INSERT INTO public.transport_agencies (id, user_id, company_name, city, status, gstin, pan_number, contact_phone)
       VALUES ($1, $2, 'C7 Transport Pvt Ltd', 'Delhi', 'approved', '07ABCDE9012A1Z5', 'ABCDE2109Q', '9999999999')`,
      [agencyId, owner]
    )
    const dm = await seedDriver('Mohan', 'tata_ace')
    const s = await seedShipment(customer, 'mixed', 'tata_ace')
    const jobId = uid()
    await su(
      `INSERT INTO public.agency_jobs (id, agency_id, shipment_id, fare, status) VALUES ($1, $2, $3, 9000, 'accepted')`,
      [jobId, agencyId, s]
    )
    const offerId = uid()
    await su(
      `INSERT INTO public.job_offers (id, shipment_id, driver_id, expires_at, status) VALUES ($1, $2, $3, now() + interval '1 day', 'pending')`,
      [offerId, s, dm.driverId]
    )
    await accept(dm, offerId)
    await progress(dm, offerId, 'pickup_arrived')
    const otp = (await offerOf(s, dm.driverId)).pickup_otp
    await progress(dm, offerId, 'in_transit', { pickup_otp: otp })
    expect((await shipmentOf(s)).status === 'in_transit', 'shipment follows the marketplace trip')
    const job = (await su(`SELECT status FROM public.agency_jobs WHERE id = $1`, [jobId])).rows[0]
    expect(job.status === 'accepted', `unrelated agency job moved to ${job.status}`)
  })

  // ---------------------------------------------------------------------------------------------
  // BOOK-4: cancel
  // ---------------------------------------------------------------------------------------------
  await testCase('D1. a stranger cannot cancel someone else\'s shipment', async () => {
    const s = await seedShipment(customer, 'stranger')
    await expectRaises(cancel(stranger, s), 'Shipment not found or access denied')
    expect((await shipmentOf(s)).status === 'pending', 'must stay pending')
  })

  let s2
  await testCase('D2. cancel_shipment cancels pending and accepted offers and frees the accepted driver', async () => {
    const d6 = await seedDriver('Farah', 'canter_17ft')
    const d7 = await seedDriver('Gopal', 'canter_17ft')
    s2 = { id: await seedShipment(customer, 'cancel', 'canter_17ft'), d6, d7 }
    expect((await dispatch(customer, s2.id, 'canter_17ft')) === 2, 'two offers')
    const o6 = await offerOf(s2.id, d6.driverId)
    await accept(d6, o6.id)
    // A pending offer of another driver that a later re-dispatch could have left behind.
    await su(
      `INSERT INTO public.job_offers (shipment_id, driver_id, expires_at, status) VALUES ($1, $2, now() + interval '1 hour', 'pending')`,
      [s2.id, d7.driverId]
    )
    const r = await cancel(customer, s2.id)
    expect(r.ok === true && r.state === 'cancelled', JSON.stringify(r))
    expect((await shipmentOf(s2.id)).status === 'cancelled', 'shipment cancelled')
    const live = (await offersOf(s2.id)).filter((o) => ['pending', 'accepted'].includes(o.status))
    expect(live.length === 0, `live offers left: ${JSON.stringify(live)}`)
    expect((await driverOf(d6.driverId)).active_job_id === null, 'accepted driver must be freed')
  })

  await testCase('D3. after cancel no driver can accept, and cancel again is unchanged', async () => {
    const o7 = await offerOf(s2.id, s2.d7.driverId)
    await expectRaises(accept(s2.d7, o7.id), 'no longer available')
    const r = await cancel(customer, s2.id)
    expect(r.ok === true && r.state === 'unchanged', JSON.stringify(r))
  })

  const legacyCancelledTrip = async (tag, offerStatus) => {
    const driver = await seedDriver(tag, 'tempo')
    const s = await seedShipment(customer, `legacy-${tag}`, 'tempo')
    const offerId = uid()
    await su(
      `INSERT INTO public.job_offers (id, shipment_id, driver_id, expires_at, status, responded_at)
       VALUES ($1, $2, $3, now() + interval '1 hour', $4, now())`,
      [offerId, s, driver.driverId, offerStatus]
    )
    await su(`UPDATE public.drivers SET active_job_id = $1 WHERE id = $2`, [offerId, driver.driverId])
    // Legacy row: the shipment was cancelled before this release, leaving the driver's offer live.
    await su(`ALTER TABLE public.shipments DISABLE TRIGGER USER`)
    await su(`UPDATE public.shipments SET status = 'cancelled' WHERE id = $1`, [s])
    await su(`ALTER TABLE public.shipments ENABLE TRIGGER USER`)
    return { driver, s, offerId }
  }

  await testCase('D4. a step on a shipment cancelled before this release closes the offer and frees the driver', async () => {
    const { driver, offerId } = await legacyCancelledTrip('Hari', 'accepted')
    const r = await progress(driver, offerId, 'pickup_arrived')
    expect(r.result_code === 'SHIPMENT_CANCELLED' && r.status === 'cancelled', JSON.stringify(r))
    const offer = (await su(`SELECT status FROM public.job_offers WHERE id = $1`, [offerId])).rows[0]
    expect(offer.status === 'cancelled', `offer status ${offer.status}`)
    expect((await driverOf(driver.driverId)).active_job_id === null, 'driver must be freed')
  })

  await testCase('D4b. a started trip on a shipment cancelled before this release is closed the same way', async () => {
    const { driver, offerId } = await legacyCancelledTrip('Hema', 'in_transit')
    const r = await progress(driver, offerId, 'delivery_arrived')
    expect(r.result_code === 'SHIPMENT_CANCELLED' && r.status === 'cancelled', JSON.stringify(r))
    expect((await driverOf(driver.driverId)).active_job_id === null, 'driver must be freed')
    // The freed driver can take new work.
    const s = await seedShipment(customer, 'afterlegacy', 'tempo')
    const fresh = uid()
    await su(
      `INSERT INTO public.job_offers (id, shipment_id, driver_id, expires_at, status) VALUES ($1, $2, $3, now() + interval '1 hour', 'pending')`,
      [fresh, s, driver.driverId]
    )
    const a = (await accept(driver, fresh)).rows[0]
    expect(a.offer_status === 'accepted', JSON.stringify(a))
  })

  await testCase('D5. a delivered trip event never turns a cancelled shipment into delivered', async () => {
    const d9 = await seedDriver('Indu', 'tempo')
    const s = await seedShipment(customer, 'latedeliver', 'tempo')
    const offerId = uid()
    await su(
      `INSERT INTO public.job_offers (id, shipment_id, driver_id, expires_at, status, pickup_otp_verified_at)
       VALUES ($1, $2, $3, now() + interval '1 hour', 'delivery_arrived', now())`,
      [offerId, s, d9.driverId]
    )
    await su(`ALTER TABLE public.shipments DISABLE TRIGGER USER`)
    await su(`UPDATE public.shipments SET status = 'cancelled' WHERE id = $1`, [s])
    await su(`ALTER TABLE public.shipments ENABLE TRIGGER USER`)
    await su(`UPDATE public.job_offers SET status = 'delivered' WHERE id = $1`, [offerId])
    expect((await shipmentOf(s)).status === 'cancelled', `status ${(await shipmentOf(s)).status}`)
  })

  await testCase('D6. the old direct status write to cancelled also closes the shipment\'s live offers', async () => {
    const d10 = await seedDriver('Jaya', 'tata_ace')
    const d11 = await seedDriver('Kabir', 'tata_ace')
    const s = await seedShipment(customer, 'direct', 'tata_ace')
    await dispatch(customer, s, 'tata_ace')
    await accept(d10, (await offerOf(s, d10.driverId)).id)
    void d11
    await asUser(customer, `UPDATE public.shipments SET status = 'cancelled' WHERE id = $1`, [s])
    const live = (await offersOf(s)).filter((o) => ['pending', 'accepted'].includes(o.status))
    expect(live.length === 0, `live offers left: ${JSON.stringify(live)}`)
    expect((await driverOf(d10.driverId)).active_job_id === null, 'accepted driver must be freed')
  })

  await testCase('D7. cancel also cancels the linked agency job that has not started', async () => {
    const owner = await createUser('agency-owner-2')
    const agencyId = uid()
    await su(
      `INSERT INTO public.transport_agencies (id, user_id, company_name, city, status, gstin, pan_number, contact_phone)
       VALUES ($1, $2, 'D7 Transport Pvt Ltd', 'Delhi', 'approved', '07ABCDE5678A1Z5', 'ABCDE8765Q', '9999999999')`,
      [agencyId, owner]
    )
    const s = await seedShipment(customer, 'agencycancel')
    const jobId = uid()
    await su(
      `INSERT INTO public.agency_jobs (id, agency_id, shipment_id, fare, status) VALUES ($1, $2, $3, 9000, 'accepted')`,
      [jobId, agencyId, s]
    )
    const r = await cancel(customer, s)
    expect(r.ok === true, JSON.stringify(r))
    const job = (await su(`SELECT status FROM public.agency_jobs WHERE id = $1`, [jobId])).rows[0]
    expect(job.status === 'cancelled', `agency job status ${job.status}`)
  })

  const agencyJobOnShipment = async (tag, gstin, pan, jobStatus) => {
    const owner = await createUser(`agency-owner-${tag}`)
    const agencyId = uid()
    await su(
      `INSERT INTO public.transport_agencies (id, user_id, company_name, city, status, gstin, pan_number, contact_phone)
       VALUES ($1, $2, $3, 'Delhi', 'approved', $4, $5, '9999999999')`,
      [agencyId, owner, `${tag} Transport Pvt Ltd`, gstin, pan]
    )
    const s = await seedShipment(customer, `direct-${tag}`)
    const jobId = uid()
    await su(
      `INSERT INTO public.agency_jobs (id, agency_id, shipment_id, fare, status) VALUES ($1, $2, $3, 9000, $4)`,
      [jobId, agencyId, s, jobStatus]
    )
    return { s, jobId }
  }

  await testCase('D9. a direct status write to cancelled also cancels the linked agency job that has not started', async () => {
    const { s, jobId } = await agencyJobOnShipment('D9', '07ABCDE3456A1Z5', 'ABCDE6543Q', 'accepted')
    await asUser(customer, `UPDATE public.shipments SET status = 'cancelled' WHERE id = $1`, [s])
    expect((await shipmentOf(s)).status === 'cancelled', 'shipment cancelled')
    const job = (await su(`SELECT status FROM public.agency_jobs WHERE id = $1`, [jobId])).rows[0]
    expect(job.status === 'cancelled', `agency job status ${job.status}`)
  })

  await testCase('D10. a direct status write to cancelled is refused while the linked agency job is in transit', async () => {
    const { s, jobId } = await agencyJobOnShipment('D10', '07ABCDE7890A1Z5', 'ABCDE0987Q', 'in_transit')
    await expectRaises(
      asUser(customer, `UPDATE public.shipments SET status = 'cancelled' WHERE id = $1`, [s]),
      'trip has already started'
    )
    expect((await shipmentOf(s)).status === 'pending', 'must stay pending')
    const job = (await su(`SELECT status FROM public.agency_jobs WHERE id = $1`, [jobId])).rows[0]
    expect(job.status === 'in_transit', `agency job status ${job.status}`)
  })

  await testCase('D8. anon cannot call cancel_shipment', async () => {
    const s = await seedShipment(customer, 'anon')
    await db.exec('RESET ROLE')
    await db.query(`SELECT set_config('request.jwt.claims', '{}', false)`)
    await db.exec('SET ROLE anon')
    try {
      await expectRaises(db.query(`SELECT public.cancel_shipment($1::uuid)`, [s]), 'permission denied')
    } finally {
      await db.exec('RESET ROLE')
    }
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
