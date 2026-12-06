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
