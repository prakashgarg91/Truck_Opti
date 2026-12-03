#!/usr/bin/env node
/**
 * #66 item 2: holding the truck when a driver is assigned — PGlite battery.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the full
 * supabase/migrations chain (including 20261203050000_agency_job_hold_truck.sql) and calls
 * the RPCs the way PostgREST does: `SET ROLE authenticated` with `request.jwt.claims` set.
 *
 * Contract under test (agency_job_hold_truck):
 *   - After a driver is assigned, the truck is reserved for the job's live offer and that
 *     driver's employment for now to now + 24 hours; the job shows the truck and keeps the driver.
 *   - Holding again is 'unchanged' and writes nothing.
 *   - A job that already has a truck (an approved load plan) holds that truck, not the one passed.
 *   - After a declined offer clears the job's truck, a load-plan job still holds its planned truck
 *     for the next driver.
 *   - Typed refusals: no_driver, no_truck, no_live_offer, vehicle_reserved (another job's hold).
 *   - A declined offer releases the hold.
 *   - Dispatcher scope only; another agency's job fails closed as not found.
 *
 * Evidence class: local DB only (PGlite, single session). No hosted PostgREST behaviour, no race.
 *
 * Usage:  node scripts/agency_job_hold_truck.db.test.mjs   (from the repo root)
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

/** First line of an error message without the harness's [SQL: ...] annotation. */
function firstLine(error) {
  const raw = error && error.message ? error.message : String(error)
  return raw.split('\n')[0].split(' [SQL:')[0].trim()
}

async function expectRaises(promise, expectedMessage) {
  try {
    await promise
  } catch (error) {
    const message = firstLine(error)
    expect(message.includes(expectedMessage), `expected error containing "${expectedMessage}", got: ${JSON.stringify(message)}`)
    return message
  }
  throw new Error(`expected the call to raise "${expectedMessage}", but it succeeded`)
}

async function expectExactError(promise, exactMessage) {
  try {
    await promise
  } catch (error) {
    const message = firstLine(error)
    expect(message === exactMessage, `expected exactly ${JSON.stringify(exactMessage)}, got: ${JSON.stringify(message)}`)
    return message
  }
  throw new Error(`expected exactly ${JSON.stringify(exactMessage)}, but the call succeeded`)
}

async function testCase(name, fn) {
  try {
    await fn()
    record(name, true)
  } catch (error) {
    const message = error && error.message ? error.message.split('\n')[0].slice(0, 240) : String(error)
    record(name, false, message)
  }
}

function parseJson(value) {
  return typeof value === 'string' ? JSON.parse(value) : value
}

async function applyMigrations() {
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
  for (const file of files) {
    const sqlText = readFileSync(join(MIGRATIONS_DIR, file), 'utf8')
    try {
      await db.exec(sqlText)
    } catch (error) {
      const message = error && error.message ? error.message.split('\n')[0] : String(error)
      throw new Error(`migration ${file} failed: ${message}`)
    }
  }
  return files
}

// ---------------------------------------------------------------------------
// Fixtures (superuser; same shapes as scripts/agency_job_commands.db.test.mjs)
// ---------------------------------------------------------------------------
let seq = 0
const uid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`

async function createUser(tag) {
  const id = uid()
  const email = `${tag}-${seq}@example.com`
  await db.query(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, $3::jsonb)`, [
    id,
    email,
    JSON.stringify({}),
  ])
  await db.query(`INSERT INTO public.users (id, email) VALUES ($1, $2)`, [id, email])
  return id
}

async function createAgencyRow(userId, tag) {
  const id = uid()
  await db.query(
    `INSERT INTO public.transport_agencies (id, user_id, company_name, city, status, gstin, pan_number)
     VALUES ($1, $2, $3, 'Delhi', 'approved', $4, $5)`,
    [id, userId, `${tag} Transport Pvt Ltd`, `07ABCDE${1000 + seq}A1Z5`, `ABCDE${4000 + seq}Q`]
  )
  return id
}

async function createDriverRow(userId, tag) {
  const id = uid()
  await db.query(
    `INSERT INTO public.drivers (id, user_id, full_name, phone, vehicle_type, status, is_online, pan_number)
     VALUES ($1, $2, $3, $4, 'eicher_14ft', 'approved', true, 'ABCDE1234F')`,
    [id, userId, `${tag} Driver`, `9${String(seq).padStart(9, '0')}`]
  )
  return id
}

async function createEmployment(agencyId, driverId, tag) {
  await db.query(
    `INSERT INTO public.agency_driver_employment (id, agency_id, driver_id, licence_number, licence_class, licence_expiry, status)
     VALUES ($1, $2, $3, $4, 'HGV', '2030-01-01', 'active')`,
    [uid(), agencyId, driverId, `DL-${tag}-${seq}`]
  )
}

/** Approved driver with an active employment at the agency. */
async function freshDriverAt(agencyId, tag) {
  const userId = await createUser(`${tag}-drv`)
  const driverId = await createDriverRow(userId, tag)
  await createEmployment(agencyId, driverId, tag)
  return driverId
}

async function addMembership(agencyId, scope, tag) {
  const userId = await createUser(tag)
  await db.query(`INSERT INTO public.agency_memberships (agency_id, user_id, scope, status) VALUES ($1, $2, $3, 'active')`, [
    agencyId,
    userId,
    scope,
  ])
  return userId
}

async function createCustomer(userId, tag) {
  const id = uid()
  await db.query(
    `INSERT INTO public.customers (id, name, phone, email, address, city, state, pincode, gst_number, pan_number, created_by)
     VALUES ($1, $2, $3, $4, $5, 'Delhi', 'Delhi', '110001', $6, $7, $8)`,
    [
      id,
      `${tag} Logistics Pvt Ltd`,
      '99999999' + String(seq).padStart(2, '0'),
      `${tag.toLowerCase()}-${seq}@example.com`,
      `${tag} Street, Demo Logistics Park`,
      `ABCDE${1000 + seq}F`,
      `FGHIJ${2000 + seq}K`,
      userId,
    ]
  )
  return id
}

let customerUserId
let customerId

/** Agency job at the given agency with an active shipment consent; optionally already driven. */
async function freshJobAt(agencyId, status = 'accepted', driverId = null) {
  const shipmentId = uid()
  const reference = `AGEXP-${++seq}-${Date.now()}`
  await db.query(
    `INSERT INTO public.shipments
       (id, shipment_id, customer_id, created_by, origin, destination, status, total_weight, estimated_cost,
        vehicle_type, pickup_date, goods_description, estimated_value)
     VALUES ($1, $2, $3, $4, 'Delhi', 'Jaipur', 'pending', 1200, 18500, 'eicher_14ft', '2026-10-12', 'Electronics', 75000)`,
    [shipmentId, reference, customerId, customerUserId]
  )
  await db.query(
    `INSERT INTO public.shipment_agency_consents (shipment_id, agency_id, granted_via, granted_by)
     VALUES ($1, $2, 'platform_dispatch', $3)`,
    [shipmentId, agencyId, customerUserId]
  )
  const jobId = uid()
  await db.query(
    `INSERT INTO public.agency_jobs (id, agency_id, shipment_id, fare, status, driver_id, assigned_at)
     VALUES ($1, $2, $3, 15000, $4, $5, CASE WHEN $5::uuid IS NULL THEN NULL ELSE now() END)`,
    [jobId, agencyId, shipmentId, status, driverId]
  )
  return jobId
}

async function jobRow(jobId) {
  const result = await db.query(`SELECT status, driver_id FROM public.agency_jobs WHERE id = $1`, [jobId])
  return result.rows[0]
}

// ---------------------------------------------------------------------------
// Role/claims switching (what PostgREST does per request)
// ---------------------------------------------------------------------------
async function actAs(sub) {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, [
    sub ? JSON.stringify({ sub, role: 'authenticated' }) : '{}',
  ])
  await db.exec('SET ROLE authenticated')
}

async function actAsService() {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', '{}', false)`)
}

async function callAssign(userId, sql, params) {
  await actAs(userId)
  try {
    const result = await db.query(sql, params)
    return parseJson(result.rows[0].r)
  } finally {
    await actAsService()
  }
}




const ASSIGN = `SELECT public.agency_job_assign_driver($1::uuid, $2::uuid) AS r`
const assign = (userId, jobId, driverId) => callAssign(userId, ASSIGN, [jobId, driverId])
const setStatus = (userId, jobId, status) =>
  callAssign(userId, `SELECT public.agency_job_set_status($1::uuid, $2::text) AS r`, [jobId, status])

/** Approved, employed driver; returns both the driver id and the driver's user id. */
async function driverWithUser(agencyId, tag) {
  const userId = await createUser(`${tag}-drv`)
  const driverId = await createDriverRow(userId, tag)
  await createEmployment(agencyId, driverId, tag)
  return { driverId, userId }
}

async function offersOf(jobId) {
  return (await db.query(
    `SELECT jo.id, jo.driver_id, jo.status, jo.expires_at, jo.offered_at, jo.pickup_otp, jo.delivery_otp,
            jo.shipment_id, aj.shipment_id AS job_shipment
       FROM public.job_offers jo JOIN public.agency_jobs aj ON aj.id = jo.agency_job_id
      WHERE jo.agency_job_id = $1 ORDER BY jo.offered_at, jo.id`, [jobId])).rows
}

async function asDriver(userId, fn) {
  await actAs(userId)
  try {
    return await fn()
  } finally {
    await actAsService()
  }
}

async function respond(userId, offerId, accept) {
  return asDriver(userId, async () =>
    (await db.query(`SELECT * FROM public.respond_to_job_offer($1::uuid, $2::boolean)`, [offerId, accept])).rows[0])
}

/** Vehicle with current document dates (reservation fixture). */
async function freshVehicleAt(agencyId, tag) {
  const id = uid()
  await db.query(
    `INSERT INTO public.agency_trucks (id, agency_id, vehicle_type, rc_number, is_available,
       insurance_expiry, fitness_expiry, permit_expiry, puc_expiry)
     VALUES ($1, $2, 'eicher_14ft', $3, true, '2030-01-01', '2030-01-01', '2030-01-01', '2030-01-01')`,
    [id, agencyId, `RC-${tag}-${seq}`]
  )
  return id
}

async function employmentIdOf(agencyId, driverId) {
  return (await db.query(
    `SELECT id FROM public.agency_driver_employment WHERE agency_id = $1 AND driver_id = $2 AND status = 'active'`,
    [agencyId, driverId])).rows[0].id
}

const HOLD = `SELECT public.agency_job_hold_truck($1::uuid, $2::uuid) AS r`
const hold = (userId, jobId, vehicleId) => callAssign(userId, HOLD, [jobId, vehicleId])

async function activeHolds(jobId) {
  return (await db.query(
    `SELECT id, job_offer_id, vehicle_id, driver_id, window_start, window_end, status, released_reason
       FROM public.fleet_assignment_reservations WHERE agency_job_id = $1 ORDER BY created_at, id`, [jobId])).rows
}

async function main() {
  await db.exec(BOOTSTRAP)
  const applied = await applyMigrations()
  console.log(`migrations applied: ${applied.length} (last=${applied[applied.length - 1]})`)

  customerUserId = await createUser('ht-customer')
  customerId = await createCustomer(customerUserId, 'HtCust')
  const ownerA = await createUser('ht-owner-a')
  const agencyA = await createAgencyRow(ownerA, 'Ht Agency A')
  const ownerB = await createUser('ht-owner-b')
  const agencyB = await createAgencyRow(ownerB, 'Ht Agency B')
  const dispatcherA = await addMembership(agencyA, 'dispatcher', 'ht-dispatcher-a')
  const viewerA = await addMembership(agencyA, 'viewer', 'ht-viewer-a')

  await testCase('H1. after assigning a driver, the truck is held for the live offer for 24 hours', async () => {
    const jobId = await freshJobAt(agencyA, 'accepted')
    const d = await driverWithUser(agencyA, 'h1')
    const vehicleId = await freshVehicleAt(agencyA, 'h1')
    const a = await assign(dispatcherA, jobId, d.driverId)
    const r = await hold(dispatcherA, jobId, vehicleId)
    expect(r && r.ok === true && r.state === 'created', `hold ${JSON.stringify(r)}`)
    const rows = await activeHolds(jobId)
    expect(rows.length === 1, `rows ${rows.length}`)
    const h = rows[0]
    expect(h.status === 'active' && h.job_offer_id === a.offer_id && h.vehicle_id === vehicleId && h.driver_id === d.driverId,
      `hold row ${JSON.stringify(h)}`)
    const hours = (new Date(h.window_end) - new Date(h.window_start)) / 3600e3
    expect(Math.abs(hours - 24) < 1e-6, `window ${hours} h`)
    expect(Math.abs(new Date(h.window_start) - Date.now()) < 5 * 60e3, `window starts ${h.window_start}`)
    const job = (await db.query(`SELECT truck_id, driver_id FROM public.agency_jobs WHERE id = $1`, [jobId])).rows[0]
    expect(job.truck_id === vehicleId && job.driver_id === d.driverId, `job ${JSON.stringify(job)}`)
  })

  await testCase('H2. holding again is unchanged and writes no second reservation', async () => {
    const jobId = await freshJobAt(agencyA, 'accepted')
    const d = await driverWithUser(agencyA, 'h2')
    const vehicleId = await freshVehicleAt(agencyA, 'h2')
    await assign(dispatcherA, jobId, d.driverId)
    const r1 = await hold(dispatcherA, jobId, vehicleId)
    const r2 = await hold(dispatcherA, jobId, vehicleId)
    expect(r1.ok === true && r2 && r2.ok === true && r2.state === 'unchanged', `second ${JSON.stringify(r2)}`)
    expect((await activeHolds(jobId)).length === 1, 'a second reservation was written')
  })

  await testCase('H3. a job that already has a truck (load plan) holds that truck, not the one passed', async () => {
    const jobId = await freshJobAt(agencyA, 'pending')
    const planTruck = await freshVehicleAt(agencyA, 'h3-plan')
    const otherTruck = await freshVehicleAt(agencyA, 'h3-other')
    await db.query(`UPDATE public.agency_jobs SET truck_id = $2 WHERE id = $1`, [jobId, planTruck])
    const d = await driverWithUser(agencyA, 'h3')
    await assign(dispatcherA, jobId, d.driverId)
    const r = await hold(dispatcherA, jobId, otherTruck)
    expect(r && r.ok === true, `hold ${JSON.stringify(r)}`)
    const rows = await activeHolds(jobId)
    expect(rows.length === 1 && rows[0].vehicle_id === planTruck, `held ${JSON.stringify(rows)}`)
  })

  await testCase('H3b. after a decline clears the job truck, the next driver still gets the load plan truck', async () => {
    const jobId = await freshJobAt(agencyA, 'pending')
    const planTruck = await freshVehicleAt(agencyA, 'h3b-plan')
    const pairedTruck = await freshVehicleAt(agencyA, 'h3b-paired')
    const shipmentId = (await db.query(`SELECT shipment_id FROM public.agency_jobs WHERE id = $1`, [jobId])).rows[0].shipment_id
    const planId = uid()
    const loadId = uid()
    await db.query(
      `INSERT INTO public.agency_load_plans (id, agency_id, name, idempotency_key) VALUES ($1, $2, $3, $3)`,
      [planId, agencyA, `h3b-plan-${seq}`])
    await db.query(
      `INSERT INTO public.agency_load_plan_loads (id, plan_id, agency_id, truck_id, total_kg, utilization_pct)
       VALUES ($1, $2, $3, $4, 1200, 60)`, [loadId, planId, agencyA, planTruck])
    await db.query(
      `INSERT INTO public.agency_load_plan_jobs (load_id, plan_id, agency_id, agency_job_id, shipment_id)
       VALUES ($1, $2, $3, $4, $5)`, [loadId, planId, agencyA, jobId, shipmentId])
    await db.query(`UPDATE public.agency_jobs SET truck_id = $2 WHERE id = $1`, [jobId, planTruck])

    const d1 = await driverWithUser(agencyA, 'h3b1')
    const a1 = await assign(dispatcherA, jobId, d1.driverId)
    expect((await hold(dispatcherA, jobId, pairedTruck)).ok === true, 'first hold failed')
    await respond(d1.userId, a1.offer_id, false)
    const cleared = (await db.query(`SELECT truck_id FROM public.agency_jobs WHERE id = $1`, [jobId])).rows[0]
    expect(cleared.truck_id === null, `decline left truck ${JSON.stringify(cleared)}`)

    const d2 = await driverWithUser(agencyA, 'h3b2')
    await assign(dispatcherA, jobId, d2.driverId)
    const r = await hold(dispatcherA, jobId, pairedTruck)
    expect(r && r.ok === true, `second hold ${JSON.stringify(r)}`)
    const active = (await activeHolds(jobId)).filter((h) => h.status === 'active')
    expect(active.length === 1 && active[0].vehicle_id === planTruck && active[0].driver_id === d2.driverId,
      `held ${JSON.stringify(active)}`)
    const job = (await db.query(`SELECT truck_id FROM public.agency_jobs WHERE id = $1`, [jobId])).rows[0]
    expect(job.truck_id === planTruck, `job truck ${JSON.stringify(job)}`)
  })

  await testCase('H4. typed refusals: no driver, no truck, no live offer', async () => {
    const noDriver = await freshJobAt(agencyA, 'accepted')
    const v = await freshVehicleAt(agencyA, 'h4')
    const r1 = await hold(dispatcherA, noDriver, v)
    expect(r1 && r1.ok === false && r1.error === 'no_driver', `no driver ${JSON.stringify(r1)}`)

    const noTruck = await freshJobAt(agencyA, 'accepted')
    const d = await driverWithUser(agencyA, 'h4')
    await assign(dispatcherA, noTruck, d.driverId)
    const r2 = await hold(dispatcherA, noTruck, null)
    expect(r2 && r2.ok === false && r2.error === 'no_truck', `no truck ${JSON.stringify(r2)}`)

    await db.query(`UPDATE public.job_offers SET expires_at = now() - interval '1 minute' WHERE agency_job_id = $1`, [noTruck])
    const r3 = await hold(dispatcherA, noTruck, v)
    expect(r3 && r3.ok === false && r3.error === 'no_live_offer', `expired offer ${JSON.stringify(r3)}`)
    expect((await activeHolds(noTruck)).length === 0, 'a reservation was written on a refusal')
  })

  await testCase('H5. a truck held by another job in the same window is refused with vehicle_reserved', async () => {
    const vehicleId = await freshVehicleAt(agencyA, 'h5')
    const job1 = await freshJobAt(agencyA, 'accepted')
    const d1 = await driverWithUser(agencyA, 'h5a')
    await assign(dispatcherA, job1, d1.driverId)
    expect((await hold(dispatcherA, job1, vehicleId)).ok === true, 'first hold failed')
    const job2 = await freshJobAt(agencyA, 'accepted')
    const d2 = await driverWithUser(agencyA, 'h5b')
    await assign(dispatcherA, job2, d2.driverId)
    const r = await hold(dispatcherA, job2, vehicleId)
    expect(r && r.ok === false && r.error === 'vehicle_reserved', `second job ${JSON.stringify(r)}`)
  })

  await testCase('H6. the driver declining the trip releases the hold', async () => {
    const jobId = await freshJobAt(agencyA, 'accepted')
    const d = await driverWithUser(agencyA, 'h6')
    const vehicleId = await freshVehicleAt(agencyA, 'h6')
    const a = await assign(dispatcherA, jobId, d.driverId)
    expect((await hold(dispatcherA, jobId, vehicleId)).ok === true, 'hold failed')
    await respond(d.userId, a.offer_id, false)
    const rows = await activeHolds(jobId)
    expect(rows.length === 1 && rows[0].status === 'released' && rows[0].released_reason === 'offer_declined',
      `after decline ${JSON.stringify(rows)}`)
  })

  await testCase('H7. viewer scope is refused; another agency\'s job fails closed as not found', async () => {
    const jobId = await freshJobAt(agencyA, 'accepted')
    const d = await driverWithUser(agencyA, 'h7')
    const vehicleId = await freshVehicleAt(agencyA, 'h7')
    await assign(dispatcherA, jobId, d.driverId)
    await expectExactError(hold(viewerA, jobId, vehicleId), 'Your access scope does not allow this action.')
    await expectExactError(hold(ownerB, jobId, vehicleId), 'Agency job not found or access denied.')
    expect((await activeHolds(jobId)).length === 0, 'a refused caller wrote a reservation')
  })

  await testCase('H8. EXECUTE is authenticated and service_role only', async () => {
    const rows = (await db.query(
      `SELECT has_function_privilege('anon', 'public.agency_job_hold_truck(uuid, uuid)', 'EXECUTE') AS anon,
              has_function_privilege('authenticated', 'public.agency_job_hold_truck(uuid, uuid)', 'EXECUTE') AS auth`)).rows[0]
    expect(rows.anon === false && rows.auth === true, JSON.stringify(rows))
  })

  const passed = results.filter((r) => r.pass).length
  const failed = results.filter((r) => !r.pass)
  console.log(`\n${passed}/${results.length} cases passed; ${failed.length} failed`)
  return passed === results.length
}

let ok = false
try {
  ok = await main()
} catch (error) {
  console.error('FAIL: harness error:', error && error.message ? error.message : error)
  ok = false
}
process.exit(ok ? 0 : 1)
