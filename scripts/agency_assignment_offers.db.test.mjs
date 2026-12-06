#!/usr/bin/env node
/**
 * #75 agency assignment offers — PGlite battery.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the full
 * supabase/migrations chain (including 20261203040000_agency_assignment_offers.sql) and calls
 * the RPCs the way PostgREST does: `SET ROLE authenticated` with `request.jwt.claims` set.
 *
 * Contract under test:
 *   - Assigning an agency's own driver creates one pending 24-hour job offer for that driver on
 *     the job's shipment, marked with agency_job_id, with 4-digit OTPs; the driver can read it.
 *   - The driver accepts it with respond_to_job_offer like a marketplace offer.
 *   - Re-assigning a pending job cancels the old driver's offer; one live offer per job.
 *   - Re-assigning after the driver accepted is trip_started and changes nothing.
 *   - Cancelling the job cancels the offer and clears the driver's active trip; a trip already at
 *     pickup or on the road refuses the cancel with trip_started.
 *   - A declined agency offer clears the job's driver.
 *   - Re-assigning the same driver renews an expired offer.
 *   - Only the agency commands may set job_offers.agency_job_id.
 *   - Renewing a same-driver offer that had a truck reservation keeps the driver on the job.
 *   - respond_to_job_offer locks an agency offer's job before the offer (dispatcher lock order).
 *
 * Evidence class: local DB only (PGlite, single session). No hosted PostgREST behaviour, no race.
 *
 * Usage:  node scripts/agency_assignment_offers.db.test.mjs   (from the repo root)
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

async function main() {
  await db.exec(BOOTSTRAP)
  const applied = await applyMigrations()
  console.log(`migrations applied: ${applied.length} (last=${applied[applied.length - 1]})`)

  customerUserId = await createUser('ao-customer')
  customerId = await createCustomer(customerUserId, 'AoCust')
  const ownerA = await createUser('ao-owner-a')
  const agencyA = await createAgencyRow(ownerA, 'Ao Agency A')
  const ownerB = await createUser('ao-owner-b')
  const agencyB = await createAgencyRow(ownerB, 'Ao Agency B')
  const dispatcherA = await addMembership(agencyA, 'dispatcher', 'ao-dispatcher-a')

  await testCase('O1. assigning a driver sends them one pending 24-hour trip offer they can see', async () => {
    const jobId = await freshJobAt(agencyA, 'accepted')
    const d = await driverWithUser(agencyA, 'o1')
    const r = await assign(dispatcherA, jobId, d.driverId)
    expect(r && r.ok === true && r.state === 'assigned' && r.offer_id, `assign ${JSON.stringify(r)}`)
    const offers = await offersOf(jobId)
    expect(offers.length === 1, `offers ${offers.length}`)
    const o = offers[0]
    expect(o.id === r.offer_id && o.driver_id === d.driverId && o.status === 'pending', `offer ${JSON.stringify(o)}`)
    expect(o.shipment_id === o.job_shipment, 'offer is on another shipment')
    const hours = (new Date(o.expires_at) - new Date(o.offered_at)) / 3600000
    expect(Math.abs(hours - 24) < 0.01, `expiry ${hours}h`)
    expect(/^[0-9]{4}$/.test(o.pickup_otp || '') && /^[0-9]{4}$/.test(o.delivery_otp || ''), 'OTP codes missing')
    const seen = await asDriver(d.userId, async () => (await db.query(
      `SELECT jo.id, s.origin FROM public.job_offers jo LEFT JOIN public.shipments s ON s.id = jo.shipment_id
        WHERE jo.driver_id = $1`, [d.driverId])).rows)
    expect(seen.length === 1 && seen[0].id === o.id && seen[0].origin === 'Delhi', `driver sees ${JSON.stringify(seen)}`)
  })

  await testCase('O2. the driver accepts the agency offer like any other and it becomes their active trip', async () => {
    const jobId = await freshJobAt(agencyA, 'accepted')
    const d = await driverWithUser(agencyA, 'o2')
    const r = await assign(dispatcherA, jobId, d.driverId)
    const res = await respond(d.userId, r.offer_id, true)
    expect(res.offer_status === 'accepted' && res.active_job_id === r.offer_id, `respond ${JSON.stringify(res)}`)
  })

  await testCase('O3. re-assigning a pending job cancels the old offer and leaves one live offer', async () => {
    const jobId = await freshJobAt(agencyA, 'accepted')
    const a = await driverWithUser(agencyA, 'o3a')
    const b = await driverWithUser(agencyA, 'o3b')
    const r1 = await assign(dispatcherA, jobId, a.driverId)
    const r2 = await assign(dispatcherA, jobId, b.driverId)
    expect(r2 && r2.ok === true && r2.state === 'assigned', `reassign ${JSON.stringify(r2)}`)
    const offers = await offersOf(jobId)
    const byId = Object.fromEntries(offers.map((o) => [o.id, o]))
    expect(byId[r1.offer_id].status === 'cancelled', `old offer ${byId[r1.offer_id].status}`)
    expect(byId[r2.offer_id].status === 'pending' && byId[r2.offer_id].driver_id === b.driverId, 'new offer wrong')
    expect(offers.filter((o) => o.status === 'pending').length === 1, 'more than one live offer')
    expect((await jobRow(jobId)).driver_id === b.driverId, 'job driver not moved')
  })

  await testCase('O4. re-assigning after the driver accepted is trip_started and nothing changes', async () => {
    const jobId = await freshJobAt(agencyA, 'accepted')
    const a = await driverWithUser(agencyA, 'o4a')
    const b = await driverWithUser(agencyA, 'o4b')
    const r1 = await assign(dispatcherA, jobId, a.driverId)
    await respond(a.userId, r1.offer_id, true)
    const r2 = await assign(dispatcherA, jobId, b.driverId)
    expect(r2 && r2.ok === false && r2.error === 'trip_started', `reassign ${JSON.stringify(r2)}`)
    const offers = await offersOf(jobId)
    expect(offers.length === 1 && offers[0].status === 'accepted', `offers ${JSON.stringify(offers.map((o) => o.status))}`)
    expect((await jobRow(jobId)).driver_id === a.driverId, 'job driver changed')
  })

  await testCase('O5. cancelling the job withdraws the offer and frees the driver; a started trip refuses', async () => {
    const pendingJob = await freshJobAt(agencyA, 'accepted')
    const p = await driverWithUser(agencyA, 'o5p')
    await assign(dispatcherA, pendingJob, p.driverId)
    const c1 = await setStatus(dispatcherA, pendingJob, 'cancelled')
    expect(c1 && c1.ok === true, `cancel pending ${JSON.stringify(c1)}`)
    expect((await offersOf(pendingJob))[0].status === 'cancelled', 'pending offer not cancelled')

    const acceptedJob = await freshJobAt(agencyA, 'accepted')
    const a = await driverWithUser(agencyA, 'o5a')
    const ra = await assign(dispatcherA, acceptedJob, a.driverId)
    await respond(a.userId, ra.offer_id, true)
    const c2 = await setStatus(dispatcherA, acceptedJob, 'cancelled')
    expect(c2 && c2.ok === true, `cancel accepted ${JSON.stringify(c2)}`)
    expect((await offersOf(acceptedJob))[0].status === 'cancelled', 'accepted offer not cancelled')
    const active = (await db.query(`SELECT active_job_id FROM public.drivers WHERE id = $1`, [a.driverId])).rows[0]
    expect(active.active_job_id === null, 'driver still has the cancelled trip active')

    const movingJob = await freshJobAt(agencyA, 'accepted')
    const m = await driverWithUser(agencyA, 'o5m')
    const rm = await assign(dispatcherA, movingJob, m.driverId)
    await respond(m.userId, rm.offer_id, true)
    await db.query(`UPDATE public.job_offers SET status = 'in_transit' WHERE id = $1`, [rm.offer_id])
    // OPS-3 (20261210042000): the trip step moves the job to in_transit, so cancel is no longer a valid move.
    expect((await jobRow(movingJob)).status === 'in_transit', 'moving job must follow the trip to in_transit')
    const c3 = await setStatus(dispatcherA, movingJob, 'cancelled')
    expect(c3 && c3.ok === false && c3.error === 'invalid_transition', `cancel moving ${JSON.stringify(c3)}`)
    // A job left 'accepted' by a trip started before that release still refuses with trip_started.
    await db.query(`UPDATE public.agency_jobs SET status = 'accepted' WHERE id = $1`, [movingJob])
    const c4 = await setStatus(dispatcherA, movingJob, 'cancelled')
    expect(c4 && c4.ok === false && c4.error === 'trip_started', `cancel legacy moving ${JSON.stringify(c4)}`)
    expect((await jobRow(movingJob)).status === 'accepted', 'moving job changed')
    expect((await offersOf(movingJob))[0].status === 'in_transit', 'moving offer changed')
  })

  await testCase('O6. a declined agency offer clears the job driver so it can be given to someone else', async () => {
    const jobId = await freshJobAt(agencyA, 'accepted')
    const d = await driverWithUser(agencyA, 'o6')
    const r = await assign(dispatcherA, jobId, d.driverId)
    const res = await respond(d.userId, r.offer_id, false)
    expect(res.offer_status === 'declined', `respond ${JSON.stringify(res)}`)
    expect((await jobRow(jobId)).driver_id === null, 'job still shows the driver who declined')
  })

  await testCase('O7. re-assigning the same driver renews an expired offer, and a live one is unchanged', async () => {
    const jobId = await freshJobAt(agencyA, 'accepted')
    const d = await driverWithUser(agencyA, 'o7')
    const r1 = await assign(dispatcherA, jobId, d.driverId)
    const same = await assign(dispatcherA, jobId, d.driverId)
    expect(same && same.ok === true && same.state === 'unchanged' && same.offer_id === r1.offer_id, `same ${JSON.stringify(same)}`)
    await db.query(`UPDATE public.job_offers SET expires_at = now() - interval '1 minute', offered_at = now() - interval '25 hours' WHERE id = $1`, [r1.offer_id])
    const r2 = await assign(dispatcherA, jobId, d.driverId)
    expect(r2 && r2.ok === true && r2.state === 'assigned' && r2.offer_id !== r1.offer_id, `renew ${JSON.stringify(r2)}`)
    const offers = await offersOf(jobId)
    const old = offers.find((o) => o.id === r1.offer_id)
    expect(old.status === 'expired', `old offer ${old.status}`)
    expect(offers.filter((o) => o.status === 'pending').length === 1, 'not exactly one live offer')
  })

  await testCase('O8. only the agency commands may set agency_job_id on an offer', async () => {
    const jobA = await freshJobAt(agencyA, 'accepted')
    const jobB = await freshJobAt(agencyB, 'accepted')
    const shipmentB = (await db.query(`SELECT shipment_id FROM public.agency_jobs WHERE id = $1`, [jobB])).rows[0].shipment_id
    const d = await driverWithUser(agencyB, 'o8')
    await actAs(ownerB)
    let outcome
    try {
      await db.query(
        `INSERT INTO public.job_offers (shipment_id, driver_id, expires_at, status, agency_job_id)
         VALUES ($1, $2, now() + interval '1 hour', 'pending', $3)`, [shipmentB, d.driverId, jobA])
      outcome = 'allowed'
    } catch (error) {
      outcome = firstLine(error)
    } finally {
      await actAsService()
    }
    expect(/set by the agency commands only/.test(outcome), `insert outcome: ${outcome}`)
    expect((await offersOf(jobA)).length === 0, 'agency A job got a foreign offer')
  })

  await testCase('O9. renewing an expired offer that had a truck reservation keeps the driver on the job', async () => {
    const jobId = await freshJobAt(agencyA, 'accepted')
    const d = await driverWithUser(agencyA, 'o9')
    const vehicleId = await freshVehicleAt(agencyA, 'o9')
    const r1 = await assign(dispatcherA, jobId, d.driverId)
    const start = new Date(Date.now() + 26 * 3600e3).toISOString()
    const end = new Date(Date.now() + 30 * 3600e3).toISOString()
    const reserved = await callAssign(ownerA,
      `SELECT public.reserve_fleet_assignment($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::timestamptz, $6::timestamptz, $7::integer, $8::text) AS r`,
      [jobId, r1.offer_id, vehicleId, await employmentIdOf(agencyA, d.driverId), start, end, 1, `o9-${seq}`])
    expect(reserved && reserved.ok === true, `reserve ${JSON.stringify(reserved)}`)
    await db.query(`UPDATE public.job_offers SET expires_at = now() - interval '1 minute' WHERE id = $1`, [r1.offer_id])
    const r2 = await assign(dispatcherA, jobId, d.driverId)
    expect(r2 && r2.ok === true && r2.state === 'assigned' && r2.offer_id !== r1.offer_id, `renew ${JSON.stringify(r2)}`)
    expect(r2.job && r2.job.driver_id === d.driverId, `reply job ${JSON.stringify(r2.job)}`)
    expect((await jobRow(jobId)).driver_id === d.driverId, 'job lost its driver after the renewal')
    const res = (await db.query(
      `SELECT status, released_reason FROM public.fleet_assignment_reservations WHERE id = $1`,
      [reserved.reservation.id])).rows[0]
    expect(res.status === 'released' && res.released_reason === 'offer_expired', `reservation ${JSON.stringify(res)}`)
    const live = (await offersOf(jobId)).filter((o) => o.status === 'pending')
    expect(live.length === 1 && live[0].id === r2.offer_id && live[0].driver_id === d.driverId, `live ${JSON.stringify(live)}`)
  })

  await testCase('O10. respond_to_job_offer locks the agency job before the offer (no deadlock with a dispatcher)', async () => {
    const def = (await db.query(
      `SELECT pg_get_functiondef('public.respond_to_job_offer(uuid, boolean, text)'::regprocedure) AS d`)).rows[0].d
    const jobLock = def.search(/FROM public\.agency_jobs aj\s+WHERE aj\.id = v_agency_job_id\s+FOR UPDATE/)
    const offerLock = def.search(/FROM public\.job_offers jo\s+WHERE jo\.id = p_job_offer_id\s+FOR UPDATE/)
    expect(jobLock > 0 && offerLock > 0 && jobLock < offerLock, `job lock at ${jobLock}, offer lock at ${offerLock}`)
    for (const fn of ['agency_job_assign_driver(uuid, uuid, boolean)', 'agency_job_set_status(uuid, text)']) {
      const d2 = (await db.query(`SELECT pg_get_functiondef('public.${fn}'::regprocedure) AS d`)).rows[0].d
      const j = d2.search(/FROM public\.agency_jobs\s+WHERE id = p_job_id[^;]*FOR UPDATE/)
      const o = d2.search(/FROM public\.job_offers\s+WHERE agency_job_id = p_job_id[^;]*FOR UPDATE/)
      expect(j > 0 && o > 0 && j < o, `${fn}: job lock at ${j}, offer lock at ${o}`)
    }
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
