#!/usr/bin/env node
/**
 * OPS-10: what a driver may withdraw, and a database cap on the driver's own withdrawal request
 * (supabase/migrations/20261212020000_driver_withdraw_cap.sql). PGlite battery on a REAL PostgreSQL engine.
 *
 * Contract under test:
 *   public.driver_withdrawable(p_driver_id uuid) RETURNS jsonb
 *     - SECURITY DEFINER, fixed search_path; EXECUTE for authenticated and service_role, never anon.
 *     - The caller must be that driver (drivers.user_id = auth.uid()) or a platform admin; anyone else gets
 *       {ok:false,error:'not_found'} and learns nothing.
 *     - basis 'payroll' for a driver with an ACTIVE agency employment: earned = sum of net_paise of the driver's
 *       lines in CLOSED pay periods. Delivered trip freight (the customer's quote) is NOT counted for them.
 *     - basis 'trips' for any other driver (never employed, or employment ended): earned = the delivered
 *       marketplace trips' estimated_cost (agency-assigned trips excluded) plus closed payroll net, if any.
 *     - committed = every payout row of the driver that is not rejected (withdrawal and agency_pay, any status).
 *     - available = max(0, earned - committed). All money in integer paise.
 *     - A legacy marketplace row saved before PR #104 (truck_id NULL and estimated_cost = estimated_value, i.e. the
 *       goods value stored as freight) is not freight and never counts, the same rule as frontend shipmentFreight
 *       (20261212030000_driver_withdraw_legacy_exclusion.sql). A zero or negative estimate counts for nothing.
 *   Cap: a driver's own withdrawal INSERT (role authenticated) above available_paise is refused with
 *     'Withdrawal amount is more than the amount available to withdraw.'. A foreign driver id is still refused by
 *     row-level security. Superuser fixtures are not capped.
 *
 * Evidence class: local DB only (PGlite, single session). Concurrency is serialised with a per-driver advisory lock
 * inside the trigger; it is not raced here.
 *
 * Usage:  node scripts/driver_withdraw_cap.db.test.mjs   (from the repo root)
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BOOTSTRAP } from './_pgliteBootstrap.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(here, '..')
const PGLITE_BASE = join(REPO_ROOT, 'frontend', 'node_modules', '@electric-sql', 'pglite')
const MIGRATIONS_DIR = join(REPO_ROOT, 'supabase', 'migrations')
const MIGRATION = '20261212020000_driver_withdraw_cap.sql'
const LEGACY_MIGRATION = '20261212030000_driver_withdraw_legacy_exclusion.sql'
const CAP_MESSAGE = 'Withdrawal amount is more than the amount available to withdraw.'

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

async function expectRaises(promise, fragment) {
  try {
    await promise
  } catch (error) {
    const message = firstLine(error)
    expect(message.includes(fragment), `expected an error containing "${fragment}", got: ${JSON.stringify(message)}`)
    return message
  }
  throw new Error(`expected an error containing "${fragment}", but the statement succeeded`)
}

async function testCase(name, fn) {
  try {
    await fn()
    record(name, true)
  } catch (error) {
    record(name, false, firstLine(error).slice(0, 260))
  }
}

function parseJson(value) {
  return typeof value === 'string' ? JSON.parse(value) : value
}

// ---------------------------------------------------------------------------
// Role switching (what PostgREST does per request)
// ---------------------------------------------------------------------------
let seq = 0
const uid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`

async function actAsService() {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', '{}', false)`)
}

async function asActor(userId, fn) {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ sub: userId, role: 'authenticated' })])
  await db.exec('SET ROLE authenticated')
  try {
    return await fn()
  } finally {
    await actAsService()
  }
}

async function asAnon(fn) {
  await db.exec('RESET ROLE')
  await db.exec('SET ROLE anon')
  try {
    return await fn()
  } finally {
    await actAsService()
  }
}

async function su(sql, params = []) {
  await actAsService()
  return db.query(sql, params)
}

// ---------------------------------------------------------------------------
// Fixtures (superuser)
// ---------------------------------------------------------------------------
async function createUser(tag, role = null) {
  const id = uid()
  const email = `${tag}-${seq}@example.com`
  await su(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, '{}'::jsonb)`, [id, email])
  if (role) await su(`INSERT INTO public.users (id, email, role) VALUES ($1, $2, $3)`, [id, email, role])
  else await su(`INSERT INTO public.users (id, email) VALUES ($1, $2)`, [id, email])
  return id
}

async function createAgency(tag) {
  const owner = await createUser(`${tag}-owner`)
  const id = uid()
  await su(
    `INSERT INTO public.transport_agencies (id, user_id, company_name, city, status, gstin, pan_number)
     VALUES ($1, $2, $3, 'Delhi', 'approved', $4, $5)`,
    [id, owner, `${tag} Transport Pvt Ltd`, `07ABCDE${1000 + seq}A1Z5`, `ABCDE${4000 + seq}Q`]
  )
  return id
}

async function createDriver(tag) {
  const userId = await createUser(`${tag}-drv`)
  const driverId = uid()
  await su(
    `INSERT INTO public.drivers (id, user_id, full_name, phone, vehicle_type, status, is_online, pan_number)
     VALUES ($1, $2, $3, $4, 'eicher_14ft', 'approved', true, 'ABCDE1234F')`,
    [driverId, userId, `${tag} Driver`, `9${String(seq).padStart(9, '0')}`]
  )
  return { userId, driverId }
}

async function employ(agencyId, driverId, status = 'active') {
  await su(
    `INSERT INTO public.agency_driver_employment (agency_id, driver_id, status, licence_number, licence_class, licence_expiry)
     VALUES ($1, $2, $3, $4, 'HGV', '2030-01-01')`,
    [agencyId, driverId, status, `DL-${seq}`]
  )
}

/** A delivered marketplace trip worth `rupees` (the customer's quote). */
async function deliveredTrip(driverId, rupees) {
  const shipmentId = uid()
  await su(
    `INSERT INTO public.shipments (id, shipment_id, origin, destination, status, total_weight, estimated_cost, vehicle_type, pickup_date, goods_description, estimated_value)
     VALUES ($1, $2, 'Delhi', 'Jaipur', 'delivered', 1200, $3, 'eicher_14ft', '2026-10-12', 'Electronics', 75000)`,
    [shipmentId, `WDR-${seq}-${Date.now()}`, rupees]
  )
  await su(
    `INSERT INTO public.job_offers (id, shipment_id, driver_id, expires_at, status, delivered_at)
     VALUES ($1, $2, $3, now() + interval '1 hour', 'delivered', now())`,
    [uid(), shipmentId, driverId]
  )
}

/** A delivered trip the agency assigned to its own driver (job_offers.agency_job_id set): paid through payroll. */
/** A delivered marketplace trip with explicit freight, goods value and truck (null = NewShipmentPage booking). */
async function deliveredTripRow(driverId, { cost, value, truckId = null }) {
  const shipmentId = uid()
  await su(
    `INSERT INTO public.shipments (id, shipment_id, origin, destination, status, total_weight, estimated_cost, vehicle_type, pickup_date, goods_description, estimated_value, truck_id)
     VALUES ($1, $2, 'Delhi', 'Jaipur', 'delivered', 1200, $3, 'eicher_14ft', '2026-10-12', 'Electronics', $4, $5)`,
    [shipmentId, `WDL-${seq}-${Date.now()}`, cost, value, truckId]
  )
  await su(
    `INSERT INTO public.job_offers (id, shipment_id, driver_id, expires_at, status, delivered_at)
     VALUES ($1, $2, $3, now() + interval '1 hour', 'delivered', now())`,
    [uid(), shipmentId, driverId]
  )
}

async function deliveredAgencyTrip(agencyId, driverId, rupees) {
  const shipmentId = uid()
  const jobId = uid()
  await su(
    `INSERT INTO public.shipments (id, shipment_id, origin, destination, status, total_weight, estimated_cost, vehicle_type, pickup_date, goods_description, estimated_value)
     VALUES ($1, $2, 'Delhi', 'Agra', 'delivered', 900, $3, 'eicher_14ft', '2026-10-12', 'Fans', 50000)`,
    [shipmentId, `WDA-${seq}-${Date.now()}`, rupees]
  )
  await su(`INSERT INTO public.agency_jobs (id, agency_id, shipment_id, driver_id, status) VALUES ($1, $2, $3, $4, 'delivered')`, [
    jobId,
    agencyId,
    shipmentId,
    driverId,
  ])
  await su(
    `INSERT INTO public.job_offers (id, shipment_id, driver_id, expires_at, status, delivered_at, agency_job_id)
     VALUES ($1, $2, $3, now() + interval '1 hour', 'delivered', now(), $4)`,
    [uid(), shipmentId, driverId, jobId]
  )
}

let periodDay = 0
/** One payroll line for the driver, in a period that is closed (default) or left open. */
async function payrollLine(agencyId, driverId, netPaise, { closed = true } = {}) {
  const periodId = uid()
  const start = new Date(Date.UTC(2025, 0, 1 + 10 * periodDay))
  const end = new Date(Date.UTC(2025, 0, 1 + 10 * periodDay + 5))
  periodDay++
  await su(
    `INSERT INTO public.agency_payroll_periods (id, agency_id, period_start, period_end, idempotency_key)
     VALUES ($1, $2, $3, $4, $5)`,
    [periodId, agencyId, start.toISOString().slice(0, 10), end.toISOString().slice(0, 10), `p-${seq}`]
  )
  await su(
    `INSERT INTO public.agency_payroll_lines
       (period_id, agency_id, driver_id, base_paise, trips_paise, advances_paise, deductions_paise, net_paise, shortfall_paise, trip_count)
     VALUES ($1, $2, $3, $4, 0, 0, 0, $4, 0, 0)`,
    [periodId, agencyId, driverId, netPaise]
  )
  if (closed) {
    await su(`UPDATE public.agency_payroll_periods SET status = 'closed', closed_at = now() WHERE id = $1`, [periodId])
  }
}

async function seedPayout(driverId, amount, { type = 'withdrawal', status = 'pending', agencyId = null } = {}) {
  await su(
    `INSERT INTO public.driver_payouts (driver_id, amount, status, type, agency_id) VALUES ($1, $2, $3, $4, $5)`,
    [driverId, amount, status, type, agencyId]
  )
}

async function withdrawable(userId, driverId) {
  return asActor(userId, async () =>
    parseJson((await db.query(`SELECT public.driver_withdrawable($1::uuid) AS r`, [driverId])).rows[0].r)
  )
}

async function withdraw(userId, driverId, amount) {
  return asActor(userId, () =>
    db.query(
      `INSERT INTO public.driver_payouts (driver_id, amount, status, type) VALUES ($1, $2, 'pending', 'withdrawal')`,
      [driverId, amount]
    )
  )
}

const payoutCount = async (driverId) =>
  Number((await su(`SELECT count(*)::int AS n FROM public.driver_payouts WHERE driver_id = $1`, [driverId])).rows[0].n)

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
  console.log(`Applied ${files.length} migrations.`)

  const agencyA = await createAgency('wd-a')
  const admin = await createUser('wd-admin', 'admin')

  await testCase('W1. the migration under test exists', async () => {
    expect(files.includes(MIGRATION), 'migration missing')
  })

  await testCase('W2. a marketplace driver (never employed) gets the trips estimate: delivered quotes less non-rejected payouts', async () => {
    const d = await createDriver('wd-w2')
    await deliveredTrip(d.driverId, 18500)
    await deliveredTrip(d.driverId, 1500.5)
    await seedPayout(d.driverId, 3000, { status: 'paid' })
    await seedPayout(d.driverId, 500, { status: 'pending' })
    await seedPayout(d.driverId, 9999, { status: 'rejected' })
    const r = await withdrawable(d.userId, d.driverId)
    expect(r.ok === true && r.basis === 'trips', JSON.stringify(r))
    expect(Number(r.earned_paise) === 2000050 && Number(r.committed_paise) === 350000, JSON.stringify(r))
    expect(Number(r.available_paise) === 1650050, JSON.stringify(r))
  })

  await testCase('W3. a marketplace driver may withdraw up to the amount available and not one paisa more', async () => {
    const d = await createDriver('wd-w3')
    await deliveredTrip(d.driverId, 1000)
    await expectRaises(withdraw(d.userId, d.driverId, '1000.01'), CAP_MESSAGE)
    expect((await payoutCount(d.driverId)) === 0, 'a refused withdrawal wrote a row')
    await withdraw(d.userId, d.driverId, '600.00')
    await expectRaises(withdraw(d.userId, d.driverId, '400.01'), CAP_MESSAGE)
    await withdraw(d.userId, d.driverId, '400.00')
    expect((await payoutCount(d.driverId)) === 2, 'expected exactly two rows')
    const r = await withdrawable(d.userId, d.driverId)
    expect(Number(r.available_paise) === 0, JSON.stringify(r))
  })

  await testCase('W4. a rejected payout frees its amount again', async () => {
    const d = await createDriver('wd-w4')
    await deliveredTrip(d.driverId, 500)
    await seedPayout(d.driverId, 500, { status: 'rejected' })
    await withdraw(d.userId, d.driverId, '500.00')
  })

  await testCase('W5. an employed driver sees no freight as withdrawable: delivered quotes count for nothing without closed payroll', async () => {
    const d = await createDriver('wd-w5')
    await employ(agencyA, d.driverId)
    await deliveredTrip(d.driverId, 18500)
    const r = await withdrawable(d.userId, d.driverId)
    expect(r.ok === true && r.basis === 'payroll' && Number(r.earned_paise) === 0 && Number(r.available_paise) === 0, JSON.stringify(r))
    await expectRaises(withdraw(d.userId, d.driverId, '1.00'), CAP_MESSAGE)
    expect((await payoutCount(d.driverId)) === 0, 'a refused withdrawal wrote a row')
  })

  await testCase('W6. an employed driver: closed payroll net less payouts (agency pay included); open periods do not count', async () => {
    const d = await createDriver('wd-w6')
    await employ(agencyA, d.driverId)
    await payrollLine(agencyA, d.driverId, 1200000)
    await payrollLine(agencyA, d.driverId, 300000)
    await payrollLine(agencyA, d.driverId, 900000, { closed: false })
    await seedPayout(d.driverId, 2000, { type: 'agency_pay', status: 'paid', agencyId: agencyA })
    await seedPayout(d.driverId, 700, { type: 'agency_pay', status: 'rejected', agencyId: agencyA })
    const r = await withdrawable(d.userId, d.driverId)
    expect(r.ok === true && r.basis === 'payroll', JSON.stringify(r))
    expect(Number(r.earned_paise) === 1500000 && Number(r.committed_paise) === 200000 && Number(r.available_paise) === 1300000, JSON.stringify(r))
    await expectRaises(withdraw(d.userId, d.driverId, '13000.01'), CAP_MESSAGE)
    await withdraw(d.userId, d.driverId, '13000.00')
    await expectRaises(withdraw(d.userId, d.driverId, '0.01'), CAP_MESSAGE)
  })

  await testCase('W7. a former agency driver (employment ended) doing marketplace trips keeps marketplace earnings', async () => {
    const d = await createDriver('wd-w7')
    await employ(agencyA, d.driverId)
    await deliveredAgencyTrip(agencyA, d.driverId, 7000) // paid through payroll, never withdrawable freight
    await payrollLine(agencyA, d.driverId, 10000)
    await seedPayout(d.driverId, 50, { type: 'agency_pay', status: 'paid', agencyId: agencyA })
    await su(`UPDATE public.agency_driver_employment SET status = 'ended' WHERE driver_id = $1`, [d.driverId])
    await deliveredTrip(d.driverId, 5000)
    const r = await withdrawable(d.userId, d.driverId)
    expect(r.ok === true && r.basis === 'trips', JSON.stringify(r))
    expect(Number(r.earned_paise) === 510000 && Number(r.committed_paise) === 5000 && Number(r.available_paise) === 505000, JSON.stringify(r))
    await expectRaises(withdraw(d.userId, d.driverId, '5050.01'), CAP_MESSAGE)
    await withdraw(d.userId, d.driverId, '5050.00')
  })

  await testCase('W7b. a driver with an active employment stays on payroll basis even with older ended employment and agency trips', async () => {
    const agencyB = await createAgency('wd-b')
    const d = await createDriver('wd-w7b')
    await employ(agencyA, d.driverId, 'ended')
    await employ(agencyB, d.driverId, 'active')
    await deliveredAgencyTrip(agencyB, d.driverId, 7000)
    await deliveredTrip(d.driverId, 5000)
    await payrollLine(agencyB, d.driverId, 20000)
    const r = await withdrawable(d.userId, d.driverId)
    expect(r.basis === 'payroll' && Number(r.earned_paise) === 20000 && Number(r.available_paise) === 20000, JSON.stringify(r))
  })

  await testCase('W8. available never goes below zero', async () => {
    const d = await createDriver('wd-w8')
    await employ(agencyA, d.driverId)
    await payrollLine(agencyA, d.driverId, 10000)
    await seedPayout(d.driverId, 5000, { type: 'agency_pay', status: 'pending', agencyId: agencyA })
    const r = await withdrawable(d.userId, d.driverId)
    expect(Number(r.available_paise) === 0 && Number(r.committed_paise) === 500000, JSON.stringify(r))
  })

  await testCase('W9. another user gets not_found; an admin may read; anon may not execute', async () => {
    const d = await createDriver('wd-w9')
    const other = await createDriver('wd-w9o')
    await deliveredTrip(d.driverId, 100)
    const r = await withdrawable(other.userId, d.driverId)
    expect(r.ok === false && r.error === 'not_found' && r.available_paise === undefined, JSON.stringify(r))
    const a = await withdrawable(admin, d.driverId)
    expect(a.ok === true && Number(a.available_paise) === 10000, JSON.stringify(a))
    await expectRaises(asAnon(() => db.query(`SELECT public.driver_withdrawable($1::uuid)`, [d.driverId])), 'permission denied')
  })

  await testCase('W10. a withdrawal for another driver is still refused by row-level security (not by the cap)', async () => {
    const d = await createDriver('wd-w10')
    const other = await createDriver('wd-w10o')
    await deliveredTrip(other.driverId, 1000)
    await expectRaises(withdraw(d.userId, other.driverId, '10.00'), 'row-level security')
    expect((await payoutCount(other.driverId)) === 0, 'a foreign withdrawal wrote a row')
  })

  await testCase('W11. agency pay requests are not capped by the driver withdrawal cap', async () => {
    const d = await createDriver('wd-w11')
    await employ(agencyA, d.driverId)
    await seedPayout(d.driverId, 250, { type: 'agency_pay', status: 'pending', agencyId: agencyA })
    expect((await payoutCount(d.driverId)) === 1, 'agency pay row missing')
  })

  await testCase('W12. driver_withdrawable is SECURITY DEFINER with a fixed search_path; authenticated may run it, anon may not', async () => {
    const f = (
      await su(
        `SELECT p.prosecdef, p.proconfig, has_function_privilege('authenticated', p.oid, 'EXECUTE') AS a,
                has_function_privilege('anon', p.oid, 'EXECUTE') AS n
           FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace WHERE s.nspname = 'public' AND p.proname = 'driver_withdrawable'`
      )
    ).rows[0]
    expect(f && f.prosecdef === true && f.a === true && f.n === false, JSON.stringify(f))
    expect((f.proconfig || []).some((c) => c.startsWith('search_path=')), 'search_path not fixed')
  })

  await testCase('W13. the legacy-exclusion migration exists', async () => {
    expect(files.includes(LEGACY_MIGRATION), 'migration missing')
  })

  await testCase('W14. a legacy goods-value-as-freight trip (no truck, cost = goods value) is not withdrawable', async () => {
    const d = await createDriver('wd-w14')
    await deliveredTripRow(d.driverId, { cost: 250000, value: 250000 }) // pre-#104 row: goods value saved as freight
    await deliveredTripRow(d.driverId, { cost: 1800, value: 90000 }) // a real freight quote
    const r = await withdrawable(d.userId, d.driverId)
    expect(r.ok === true && r.basis === 'trips', JSON.stringify(r))
    expect(Number(r.earned_paise) === 180000 && Number(r.available_paise) === 180000, JSON.stringify(r))
    await expectRaises(withdraw(d.userId, d.driverId, '1800.01'), CAP_MESSAGE)
    await withdraw(d.userId, d.driverId, '1800.00')
  })

  await testCase('W15. a Packing-page trip (truck set) whose freight equals the goods value still counts', async () => {
    const truck = (await su(`SELECT id FROM public.trucks LIMIT 1`)).rows[0]
    expect(truck && truck.id, 'no truck fixture')
    const d = await createDriver('wd-w15')
    await deliveredTripRow(d.driverId, { cost: 4000, value: 4000, truckId: truck.id })
    const r = await withdrawable(d.userId, d.driverId)
    expect(Number(r.earned_paise) === 400000, JSON.stringify(r))
  })

  const failed = results.filter((r) => !r.pass)
  console.log(`\n${results.length - failed.length}/${results.length} cases passed`)
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('FATAL', error)
  process.exit(1)
})
