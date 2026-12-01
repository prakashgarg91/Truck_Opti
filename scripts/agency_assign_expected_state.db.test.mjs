#!/usr/bin/env node
/**
 * agency_job_assign_driver expected-unassigned guard (p_expect_unassigned) — PGlite battery.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the full
 * supabase/migrations chain (including 20261130040000_assign_driver_expected_state.sql) and calls
 * the RPC the way PostgREST does: `SET ROLE authenticated` with `request.jwt.claims` set.
 *
 * Contract under test:
 *   - p_expect_unassigned = true on an accepted job with no driver assigns the driver.
 *   - p_expect_unassigned = true when the job already has a driver returns
 *     {ok:false, error:'job_already_assigned'} and leaves the first driver in place.
 *   - p_expect_unassigned = true on a pending job (no driver) is also job_already_assigned.
 *   - p_expect_unassigned = true on a terminal job stays job_not_assignable (checked first).
 *   - p_expect_unassigned = false (default) still re-assigns a job that already has a driver.
 *   - A two-argument call still resolves (the default covers existing callers).
 *   - Exactly one overload of agency_job_assign_driver exists in public.
 *   - Cross-agency access stays 'Job not found or access denied.' and anon is denied.
 *
 * Evidence class: local DB only (PGlite, single session). No hosted PostgREST behaviour, no race.
 *
 * Usage:  node scripts/agency_assign_expected_state.db.test.mjs   (from the repo root)
 * Exit 0 = every case passed; any failure exits 1. A missing PGlite install is a loud failure.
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

const ASSIGN_TWO = `SELECT public.agency_job_assign_driver($1::uuid, $2::uuid) AS r`
const ASSIGN_EXPECT = `SELECT public.agency_job_assign_driver($1::uuid, $2::uuid, $3::boolean) AS r`

const assignTwo = (userId, jobId, driverId) => callAssign(userId, ASSIGN_TWO, [jobId, driverId])
const assignExpect = (userId, jobId, driverId, expectUnassigned) =>
  callAssign(userId, ASSIGN_EXPECT, [jobId, driverId, expectUnassigned])

async function main() {
  await db.exec(BOOTSTRAP)
  const applied = await applyMigrations()
  console.log(`migrations applied: ${applied.length} (last=${applied[applied.length - 1]})`)

  customerUserId = await createUser('agexp-customer')
  customerId = await createCustomer(customerUserId, 'AgExpCust')
  const ownerA = await createUser('agexp-owner-a')
  const agencyA = await createAgencyRow(ownerA, 'AgExp Agency A')
  const ownerB = await createUser('agexp-owner-b')
  const agencyB = await createAgencyRow(ownerB, 'AgExp Agency B')
  const dispatcherA = await addMembership(agencyA, 'dispatcher', 'agexp-dispatcher-a')
  const dispatcherB = await addMembership(agencyB, 'dispatcher', 'agexp-dispatcher-b')

  await testCase('E1. expect_unassigned=true on an unassigned accepted job assigns the driver', async () => {
    const jobId = await freshJobAt(agencyA, 'accepted')
    const driver = await freshDriverAt(agencyA, 'e1')
    const r = await assignExpect(dispatcherA, jobId, driver, true)
    expect(r && r.ok === true && r.state === 'assigned', `expected ok/assigned, got ${JSON.stringify(r)}`)
    expect((await jobRow(jobId)).driver_id === driver, 'driver not persisted')
  })

  await testCase('E2. second expect_unassigned=true assign is job_already_assigned and the first driver stays', async () => {
    const jobId = await freshJobAt(agencyA, 'accepted')
    const first = await freshDriverAt(agencyA, 'e2a')
    const second = await freshDriverAt(agencyA, 'e2b')
    const setup = await assignExpect(dispatcherA, jobId, first, true)
    expect(setup && setup.ok === true, `setup assign failed: ${JSON.stringify(setup)}`)
    const r = await assignExpect(dispatcherA, jobId, second, true)
    expect(r && r.ok === false && r.error === 'job_already_assigned', `got ${JSON.stringify(r)}`)
    const row = await jobRow(jobId)
    expect(row.driver_id === first, `first driver replaced: ${row.driver_id}`)
  })

  await testCase('E3. expect_unassigned=true with the SAME driver already assigned is refused without change', async () => {
    const driver = await freshDriverAt(agencyA, 'e3')
    const jobId = await freshJobAt(agencyA, 'accepted', driver)
    const before = await jobRow(jobId)
    const r = await assignExpect(dispatcherA, jobId, driver, true)
    expect(r && r.ok === false && r.error === 'job_already_assigned', `got ${JSON.stringify(r)}`)
    const after = await jobRow(jobId)
    expect(after.driver_id === before.driver_id && after.status === before.status, 'refused assign changed the job')
  })

  await testCase('E4. expect_unassigned=false (explicit and default) still re-assigns an already-driven job', async () => {
    const first = await freshDriverAt(agencyA, 'e4a')
    const second = await freshDriverAt(agencyA, 'e4b')
    const jobId = await freshJobAt(agencyA, 'accepted', first)
    const explicit = await assignExpect(dispatcherA, jobId, second, false)
    expect(explicit && explicit.ok === true && explicit.state === 'assigned', `explicit false: ${JSON.stringify(explicit)}`)
    expect((await jobRow(jobId)).driver_id === second, 'explicit false did not reassign')
    const third = await freshDriverAt(agencyA, 'e4c')
    const implicit = await assignTwo(dispatcherA, jobId, third)
    expect(implicit && implicit.ok === true && implicit.state === 'assigned', `two-arg call: ${JSON.stringify(implicit)}`)
    expect((await jobRow(jobId)).driver_id === third, 'two-argument call did not reassign (default must be false)')
  })

  await testCase('E5. expect_unassigned=true on a pending job is job_already_assigned and changes nothing', async () => {
    const jobId = await freshJobAt(agencyA, 'pending')
    const driver = await freshDriverAt(agencyA, 'e5')
    const r = await assignExpect(dispatcherA, jobId, driver, true)
    expect(r && r.ok === false && r.error === 'job_already_assigned', `got ${JSON.stringify(r)}`)
    expect((await jobRow(jobId)).driver_id === null, 'refused assign set the driver')
  })

  await testCase('E6. expect_unassigned=true on an in_transit job stays job_not_assignable (terminal check first)', async () => {
    const jobId = await freshJobAt(agencyA, 'in_transit')
    const driver = await freshDriverAt(agencyA, 'e6')
    const r = await assignExpect(dispatcherA, jobId, driver, true)
    expect(r && r.ok === false && r.error === 'job_not_assignable', `got ${JSON.stringify(r)}`)
    expect((await jobRow(jobId)).driver_id === null, 'refused assign set the driver')
  })

  await testCase('E7. cross-agency: agency B dispatcher cannot touch agency A job with expect_unassigned=true', async () => {
    const jobId = await freshJobAt(agencyA, 'accepted')
    const driver = await freshDriverAt(agencyB, 'e7')
    await expectExactError(assignExpect(dispatcherB, jobId, driver, true), 'Job not found or access denied.')
    expect((await jobRow(jobId)).driver_id === null, 'agency-A job changed by agency-B dispatcher')
  })

  await testCase('E8. anon is denied EXECUTE on the three-argument signature', async () => {
    await db.exec('RESET ROLE')
    await db.query(`SELECT set_config('request.jwt.claims', '{}', false)`)
    await db.exec('SET ROLE anon')
    try {
      await expectRaises(db.query(ASSIGN_EXPECT, [uid(), uid(), true]), 'permission denied')
    } finally {
      await actAsService()
    }
  })

  await testCase('E9. exactly one agency_job_assign_driver overload exists (no ambiguity for two-argument calls)', async () => {
    const result = await db.query(
      `SELECT count(*)::int AS n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = 'agency_job_assign_driver'`
    )
    expect(result.rows[0].n === 1, `expected 1 overload, found ${result.rows[0].n}`)
  })

  const passed = results.filter((r) => r.pass).length
  const failed = results.filter((r) => !r.pass)
  console.log(`\n${passed}/${results.length} cases passed; ${failed.length} failed`)
  if (failed.length) {
    console.log('First failing cases:')
    for (const f of failed.slice(0, 10)) console.log(`  - ${f.name}`)
  }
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
