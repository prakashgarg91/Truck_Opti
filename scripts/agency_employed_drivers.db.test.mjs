#!/usr/bin/env node
/**
 * Agency employed drivers (Drivers page roster incl. drivers with no truck yet), PGlite battery.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the
 * supabase/migrations chain including 20261130030000_agency_employed_drivers.sql and calls the
 * RPC the way PostgREST does: `SET ROLE authenticated` with `request.jwt.claims` set to the caller.
 *
 * Pinned contract:
 *   public.agency_employed_drivers() RETURNS TABLE(driver_id, full_name, phone, home_city,
 *     vehicle_type, rating, total_trips, truck_id, truck_rc_number, employed_since)
 *     - SECURITY DEFINER, STABLE, SET search_path = public, pg_temp; agency from the caller via
 *       resolve_caller_agency_for_scopes(dispatcher, fleet_manager, finance). The owner passes
 *       through the resolver. viewer and no-agency callers are refused with an exception.
 *     - Agency must be operational (suspended agency refused).
 *     - One row per ACTIVE employment of the caller's agency. truck_id / truck_rc_number are
 *       NULL when the driver has no truck of that agency. Ended employments are never listed.
 *     - Other agencies' employments are never visible.
 *     - EXECUTE: authenticated and service_role only (not PUBLIC, not anon).
 *
 * Evidence class: local DB only (PGlite, single session).
 * Usage:  node scripts/agency_employed_drivers.db.test.mjs   (from the repo root)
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

const rawQuery = db.query.bind(db)
const rawExec = db.exec.bind(db)
db.query = async (sql, params) => {
  try {
    return await rawQuery(sql, params)
  } catch (error) {
    error.message = `${error.message} [SQL: ${String(sql).replace(/\s+/g, ' ').trim().slice(0, 140)}]`
    throw error
  }
}
db.exec = async (sql) => {
  try {
    return await rawExec(sql)
  } catch (error) {
    error.message = `${error.message} [SQL: ${String(sql).replace(/\s+/g, ' ').trim().slice(0, 140)}]`
    throw error
  }
}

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
  return raw.split('\n')[0].split(' [SQL:')[0].trim()
}

/** Per-case resilience: a failing case records FAIL and the battery keeps running. */
async function testCase(name, fn) {
  try {
    await fn()
    record(name, true)
  } catch (error) {
    const message = error && error.message ? error.message.split('\n')[0].slice(0, 240) : String(error)
    record(name, false, message)
  }
}

/** Resolves with the refusal message when the call is refused, or null when it was accepted. */
async function refusal(promise) {
  try {
    await promise
    return null
  } catch (error) {
    return firstLine(error)
  }
}

let seq = 0
const uid = () => `00000000-0000-4000-9000-${String(++seq).padStart(12, '0')}`

async function actAs(sub) {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, [
    sub ? JSON.stringify({ sub, role: 'authenticated' }) : '{}',
  ])
  await db.exec('SET ROLE authenticated')
}

async function actAsService() {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, ['{}'])
}

/** Runs fn as the authenticated role for `userId`, then returns to superuser. */
async function asActor(userId, fn) {
  await actAs(userId)
  try {
    return await fn()
  } finally {
    await actAsService()
  }
}

/** Runs one statement as the anon role (no claims), then returns to superuser. */
async function asAnon(sql) {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', '{}', false)`)
  await db.exec('SET ROLE anon')
  try {
    return await db.query(sql)
  } finally {
    await actAsService()
  }
}

/** Superuser statement (service-role equivalent). */
async function su(sql, params = []) {
  await actAsService()
  return db.query(sql, params)
}

async function suOne(sql, params = []) {
  return (await su(sql, params)).rows[0]
}

async function applyMigrations() {
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
  for (const file of files) {
    try {
      await db.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'))
    } catch (error) {
      const message = error && error.message ? error.message.split('\n')[0] : String(error)
      throw new Error(`migration ${file} failed: ${message}`)
    }
  }
  return files
}

// ---------------------------------------------------------------------------
// Fixtures (superuser)
// ---------------------------------------------------------------------------
async function createUser(tag) {
  const id = uid()
  const email = `${tag}-${seq}@example.com`
  await su(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, $3::jsonb)`, [id, email, '{}'])
  await su(`INSERT INTO public.users (id, email) VALUES ($1, $2)`, [id, email])
  return id
}

async function createAgencyRow(userId, tag, status) {
  const id = uid()
  await su(
    `INSERT INTO public.transport_agencies (id, user_id, company_name, city, status, gstin, pan_number)
     VALUES ($1, $2, $3, 'Delhi', $4, $5, $6)`,
    [id, userId, `${tag} Transport Pvt Ltd`, status, `07ABCDE${1000 + seq}A1Z5`, `ABCDE${4000 + seq}Q`]
  )
  return id
}

async function seedStaff(agencyId, tag, scope) {
  const userId = await createUser(tag)
  await su(
    `INSERT INTO public.agency_memberships (id, agency_id, user_id, scope, status, revoked_at)
     VALUES ($1, $2, $3, $4, 'active', NULL)`,
    [uid(), agencyId, userId, scope]
  )
  return userId
}

async function createDriver(name, phone) {
  const id = uid()
  await su(
    `INSERT INTO public.drivers (id, full_name, phone, vehicle_type, home_city, rating, total_trips, status, pan_number)
     VALUES ($1, $2, $3, 'tata_407', 'Pune', 4.50, 12, 'approved', 'QWERT1234Y')`,
    [id, name, phone]
  )
  return id
}

async function employ(agencyId, driverId, status = 'active') {
  await su(
    `INSERT INTO public.agency_driver_employment (agency_id, driver_id, status) VALUES ($1, $2, $3)`,
    [agencyId, driverId, status]
  )
}

async function createTruck(agencyId, rcNumber, driverId) {
  const id = uid()
  await su(
    `INSERT INTO public.agency_trucks (id, agency_id, vehicle_type, rc_number, is_available, driver_id)
     VALUES ($1, $2, 'eicher_14ft', $3, true, $4)`,
    [id, agencyId, rcNumber, driverId]
  )
  return id
}

const ROSTER_SQL = `SELECT driver_id, full_name, phone, home_city, vehicle_type, rating::text AS rating,
  total_trips, truck_id, truck_rc_number FROM public.agency_employed_drivers() ORDER BY full_name`

async function rosterAs(userId) {
  return asActor(userId, async () => (await db.query(ROSTER_SQL)).rows)
}

let ownerA, ownerB, ownerS
let agencyA, agencyB, agencyS
let fleetA, financeA, dispatcherA, viewerA, staffS, noAgency
let drvPlain, drvTruck, drvEnded, drvOtherAgency, drvSuspended, drvLateHire
let truckA

async function setupFixtures() {
  ownerA = await createUser('edr-owner-a')
  agencyA = await createAgencyRow(ownerA, 'EDR A', 'approved')
  ownerB = await createUser('edr-owner-b')
  agencyB = await createAgencyRow(ownerB, 'EDR B', 'approved')
  ownerS = await createUser('edr-owner-s')
  agencyS = await createAgencyRow(ownerS, 'EDR S', 'suspended')

  fleetA = await seedStaff(agencyA, 'edr-fleet', 'fleet_manager')
  financeA = await seedStaff(agencyA, 'edr-finance', 'finance')
  dispatcherA = await seedStaff(agencyA, 'edr-dispatcher', 'dispatcher')
  viewerA = await seedStaff(agencyA, 'edr-viewer', 'viewer')
  staffS = await seedStaff(agencyS, 'edr-staff-s', 'finance')
  noAgency = await createUser('edr-no-agency')

  drvPlain = await createDriver('Asha Plain', '9000000001')
  drvTruck = await createDriver('Bharat Truck', '9000000002')
  drvEnded = await createDriver('Chirag Ended', '9000000003')
  drvOtherAgency = await createDriver('Divya Agency B', '9000000004')
  drvSuspended = await createDriver('Esha Suspended', '9000000005')
  drvLateHire = await createDriver('Farid Late', '9000000006')

  await employ(agencyA, drvPlain, 'active')
  await employ(agencyA, drvTruck, 'active')
  await employ(agencyA, drvEnded, 'ended')
  await employ(agencyB, drvOtherAgency, 'active')
  await employ(agencyS, drvSuspended, 'active')

  truckA = await createTruck(agencyA, 'RC-EDR-A-001', drvTruck)
}

function byId(rows, id) {
  return rows.find((r) => r.driver_id === id)
}

async function main() {
  await db.exec(BOOTSTRAP)
  const applied = await applyMigrations()
  console.log(`migrations applied: ${applied.length} (last=${applied[applied.length - 1]})`)
  await setupFixtures()

  await testCase('E01. function is SECURITY DEFINER with a pinned search_path; anon has no EXECUTE, authenticated has', async () => {
    const meta = await suOne(
      `SELECT p.prosecdef AS definer, p.proconfig::text AS config FROM pg_proc p
       WHERE p.oid = 'public.agency_employed_drivers()'::regprocedure`
    )
    expect(meta && meta.definer === true, 'function is not SECURITY DEFINER')
    expect(String(meta.config).includes('search_path'), `search_path not pinned: ${meta.config}`)
    const anonCan = (await suOne(`SELECT has_function_privilege('anon', 'public.agency_employed_drivers()', 'EXECUTE') AS ok`)).ok
    const authCan = (await suOne(`SELECT has_function_privilege('authenticated', 'public.agency_employed_drivers()', 'EXECUTE') AS ok`)).ok
    expect(anonCan === false, 'anon can execute agency_employed_drivers')
    expect(authCan === true, 'authenticated cannot execute agency_employed_drivers')
  })

  await testCase('E02. anon is denied at the grant level', async () => {
    const err = await refusal(asAnon(`SELECT * FROM public.agency_employed_drivers()`))
    expect(err !== null, 'anon call was accepted')
  })

  await testCase('E03. employed driver with no truck is listed, with truck columns NULL', async () => {
    const rows = await rosterAs(fleetA)
    const row = byId(rows, drvPlain)
    expect(row, 'employed driver without a truck is missing')
    expect(row.full_name === 'Asha Plain' && row.phone === '9000000001', 'name or phone wrong')
    expect(row.truck_id === null && row.truck_rc_number === null, 'truck columns should be NULL')
    expect(row.home_city === 'Pune' && row.vehicle_type === 'tata_407', 'profile columns wrong')
  })

  await testCase('E04. employed driver with a truck shows that truck', async () => {
    const row = byId(await rosterAs(fleetA), drvTruck)
    expect(row, 'employed driver with a truck is missing')
    expect(row.truck_id === truckA, `truck_id ${row.truck_id} != ${truckA}`)
    expect(row.truck_rc_number === 'RC-EDR-A-001', 'truck_rc_number wrong')
  })

  await testCase('E05. an ended employment is never listed', async () => {
    expect(!byId(await rosterAs(fleetA), drvEnded), 'ended employment is listed')
  })

  await testCase('E06. cross-agency isolation: agency A never sees agency B or S employments', async () => {
    const rows = await rosterAs(fleetA)
    expect(!byId(rows, drvOtherAgency), 'agency B driver visible to agency A')
    expect(!byId(rows, drvSuspended), 'suspended agency driver visible to agency A')
    const bRows = await rosterAs(ownerB)
    expect(byId(bRows, drvOtherAgency), 'owner B cannot see its own employed driver')
    expect(!byId(bRows, drvPlain) && !byId(bRows, drvTruck), 'agency A driver visible to agency B')
  })

  await testCase('E07. the owner, finance and dispatcher scopes can read the roster', async () => {
    expect(byId(await rosterAs(ownerA), drvPlain), 'owner cannot read the roster')
    expect(byId(await rosterAs(financeA), drvPlain), 'finance cannot read the roster')
    expect(byId(await rosterAs(dispatcherA), drvPlain), 'dispatcher cannot read the roster')
  })

  await testCase('E08. viewer is refused', async () => {
    const err = await refusal(asActor(viewerA, () => db.query(ROSTER_SQL)))
    expect(err !== null, 'viewer call was accepted')
  })

  await testCase('E09. suspended agency is refused, even for its own staff', async () => {
    const err = await refusal(asActor(staffS, () => db.query(ROSTER_SQL)))
    expect(err !== null, 'suspended agency staff call was accepted')
    expect(/approval/i.test(err), `unexpected refusal: ${err}`)
  })

  await testCase('E10. a user with no agency is refused', async () => {
    const err = await refusal(asActor(noAgency, () => db.query(ROSTER_SQL)))
    expect(err !== null, 'no-agency call was accepted')
  })

  await testCase('E11. a new hire appears, and an ended hire disappears', async () => {
    await employ(agencyA, drvLateHire, 'active')
    expect(byId(await rosterAs(fleetA), drvLateHire), 'new hire not listed')
    await su(`UPDATE public.agency_driver_employment SET status = 'ended' WHERE agency_id = $1 AND driver_id = $2`, [agencyA, drvLateHire])
    expect(!byId(await rosterAs(fleetA), drvLateHire), 'ended hire still listed')
  })

  await testCase('E12. a truck assigned to a no-truck driver shows up on the next read', async () => {
    const t2 = await createTruck(agencyA, 'RC-EDR-A-002', drvPlain)
    const row = byId(await rosterAs(fleetA), drvPlain)
    expect(row.truck_id === t2 && row.truck_rc_number === 'RC-EDR-A-002', 'driver did not pick up the new truck')
  })

  const passed = results.filter((r) => r.pass).length
  const failed = results.filter((r) => !r.pass)
  console.log(`\n${passed}/${results.length} cases passed; ${failed.length} failed`)
  for (const f of failed.slice(0, 10)) console.log(`  - ${f.name}`)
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
