#!/usr/bin/env node
/**
 * Agency fuel logs and tyre management (TO-150) — PGlite battery.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the full
 * supabase/migrations chain (including 20261130010000_fuel_tyre_management.sql) and drives the
 * commands the way PostgREST does per request: `SET ROLE authenticated` with `request.jwt.claims`
 * set to the caller's sub, `SET ROLE service_role` for direct service-role attempts, `SET ROLE anon`
 * for anonymous attempts.
 *
 * Covered rules (mirrors the agency_expenses protections):
 *   - RLS: owner and every active staff scope (dispatcher, fleet_manager, finance, viewer) read their
 *     agency's rows; other agencies, revoked members, suspended-agency staff, users with no agency
 *     and anon read nothing. No direct INSERT/UPDATE/DELETE for authenticated, anon has no privileges.
 *   - Write scopes: owner, fleet_manager and finance. Dispatcher and viewer get forbidden_scope.
 *   - Subscription write guard: each write command calls agency_subscription_assert 'record_add'
 *     after scope resolution; with enforcement on an expired agency is refused with SB002.
 *   - Idempotency: same key and payload replay (no new row); same key, other payload is refused.
 *   - Fuel: litres > 0 (CHECK and command), amounts >= 0, odometer strictly increasing per truck and
 *     at most 5,000 km per step (command pre-check and BEFORE INSERT backstop trigger).
 *   - Tyres: a tyre is fitted on at most one truck at a time; one tyre per (truck, position) while
 *     fitted (partial unique index); a retired tyre cannot be fitted; a fitted tyre cannot be fitted
 *     again; rotate/remove/puncture need the tyre on that truck; retread needs a tyre in stock;
 *     odometer per tyre never goes back across its events.
 *   - Append-only: agency_fuel_logs and agency_tyre_events refuse UPDATE, DELETE and TRUNCATE for
 *     every role, service_role included. agency_tyres changes only through commands (service_role is
 *     refused directly).
 *   - Grants: the four commands are EXECUTE for authenticated and service_role only; trigger
 *     functions are not executable by API roles.
 *
 * Evidence class: local DB only (PGlite, single session). Hosted PostgREST / GoTrue behaviour is NOT
 * covered. Concurrency is not raced; duplicates are sequential.
 *
 * Usage:  node scripts/fuel_tyre.db.test.mjs   (from the repo root)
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
const FT_FILE = '20261130010000_fuel_tyre_management.sql'

if (!existsSync(PGLITE_BASE)) {
  console.error('FAIL: PGlite not found at ' + PGLITE_BASE + ' — run `npm ci` in frontend/ first.')
  process.exit(1)
}

const { PGlite } = await import(pathToFileURL(join(PGLITE_BASE, 'dist', 'index.js')).href)
const { uuid_ossp } = await import(pathToFileURL(join(PGLITE_BASE, 'dist', 'contrib', 'uuid_ossp.js')).href)

const db = await PGlite.create({ extensions: { uuid_ossp } })

// Annotate failures with the offending SQL so a harness error is diagnosable.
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

/** First line of an error message with the harness's [SQL: ...] annotation removed. */
function firstLine(error) {
  const raw = error && error.message ? error.message : String(error)
  return raw.split('\n')[0].split(' [SQL:')[0].trim()
}

/** Passes only if the promise rejects with a message containing `fragment`. */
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

/** Exact {ok:false,error} shape. */
function expectResult(r, error) {
  expect(r && r.ok === false && r.error === error, `expected {ok:false,error:'${error}'}, got ${String(JSON.stringify(r)).slice(0, 200)}`)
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

/** Runs every sub-check and reports ALL failing ones in one case. */
async function gather(checks) {
  const failures = []
  for (const [label, fn] of checks) {
    try {
      await fn()
    } catch (error) {
      failures.push(`${label}: ${firstLine(error)}`)
    }
  }
  if (failures.length) throw new Error(failures.join(' ; '))
}

function parseJson(value) {
  return typeof value === 'string' ? JSON.parse(value) : value
}

const isoOffset = (days) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)

// ---------------------------------------------------------------------------
// Migrations
// ---------------------------------------------------------------------------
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
// Ids and role switching (what PostgREST does per request)
// ---------------------------------------------------------------------------
let seq = 0
const uid = () => `00000000-0000-4000-9000-${String(++seq).padStart(12, '0')}`
let nonce = 0
const nx = (prefix) => `${prefix}-${++nonce}`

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
async function asAnon(sql, params = []) {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', '{}', false)`)
  await db.exec('SET ROLE anon')
  try {
    return await db.query(sql, params)
  } finally {
    await actAsService()
  }
}

/** Runs one statement as service_role; resolves { rows } or { error } (never throws). */
async function asServiceRole(sql, params = []) {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', '{}', false)`)
  await db.exec('SET ROLE service_role')
  try {
    return { rows: (await db.query(sql, params)).rows }
  } catch (error) {
    return { error: firstLine(error) }
  } finally {
    await actAsService()
  }
}

/** Superuser statement (migration-owner equivalent). Always resets the role first. */
async function su(sql, params = []) {
  await actAsService()
  return db.query(sql, params)
}

async function suOne(sql, params = []) {
  return (await su(sql, params)).rows[0]
}

/** Direct DML as an actor; resolves to { rows } or { error } (never throws). */
async function dmlOutcome(who, sql, params) {
  return asActor(who, async () => {
    try {
      return { rows: (await db.query(sql, params)).rows }
    } catch (error) {
      return { error: firstLine(error) }
    }
  })
}

/** Visible row count for an actor, filtered to one agency (RLS applied). */
async function visibleCount(who, table, agencyId) {
  return asActor(who, async () => {
    const r = await db.query(`SELECT count(*)::int AS n FROM public.${table} WHERE agency_id = $1`, [agencyId])
    return r.rows[0].n
  })
}

// ---------------------------------------------------------------------------
// Fixtures (superuser)
// ---------------------------------------------------------------------------
async function createUser(tag) {
  const id = uid()
  const email = `${tag}-${seq}@example.com`
  await su(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, $3::jsonb)`, [id, email, JSON.stringify({})])
  await su(`INSERT INTO public.users (id, email) VALUES ($1, $2)`, [id, email])
  return id
}

async function createAgencyRow(userId, tag, status = 'approved') {
  const id = uid()
  await su(
    `INSERT INTO public.transport_agencies (id, user_id, company_name, city, status, gstin, pan_number)
     VALUES ($1, $2, $3, 'Delhi', $4, $5, $6)`,
    [id, userId, `${tag} Transport Pvt Ltd`, status, `07ABCDE${1000 + seq}A1Z5`, `ABCDE${4000 + seq}Q`]
  )
  return id
}

/** Membership row seeded by superuser (status 'revoked' also needs revoked_at, table CHECK). */
async function seedStaff(agencyId, tag, scope, status = 'active') {
  const userId = await createUser(tag)
  await su(
    `INSERT INTO public.agency_memberships (id, agency_id, user_id, scope, status, revoked_at)
     VALUES ($1, $2, $3, $4, $5, $6::timestamptz)`,
    [uid(), agencyId, userId, scope, status, status === 'revoked' ? new Date().toISOString() : null]
  )
  return userId
}

/** Truck seeded by superuser. vehicle_type 'eicher_14ft' is in the existing vehicle catalog. */
async function seedTruck(agencyId) {
  const id = uid()
  await su(`INSERT INTO public.agency_trucks (id, agency_id, vehicle_type, rc_number) VALUES ($1, $2, 'eicher_14ft', $3)`, [
    id,
    agencyId,
    `DL02FT${1000 + seq}`,
  ])
  return id
}

// Handles assigned in setupFixtures().
let ownerA, ownerB, ownerS, agencyA, agencyB, agencyS
let fleetA, financeA, dispatcherA, viewerA, revokedA, suspendedStaffS, noAgency
let truckB0

async function setupFixtures() {
  ownerA = await createUser('ft-owner-a')
  agencyA = await createAgencyRow(ownerA, 'Fleet Care A', 'approved')
  ownerB = await createUser('ft-owner-b')
  agencyB = await createAgencyRow(ownerB, 'Fleet Care B', 'approved')
  ownerS = await createUser('ft-owner-s')
  agencyS = await createAgencyRow(ownerS, 'Fleet Care S', 'suspended')

  fleetA = await seedStaff(agencyA, 'ft-fleet', 'fleet_manager')
  financeA = await seedStaff(agencyA, 'ft-finance', 'finance')
  dispatcherA = await seedStaff(agencyA, 'ft-dispatcher', 'dispatcher')
  viewerA = await seedStaff(agencyA, 'ft-viewer', 'viewer')
  revokedA = await seedStaff(agencyA, 'ft-revoked', 'fleet_manager', 'revoked')
  suspendedStaffS = await seedStaff(agencyS, 'ft-suspended-staff', 'fleet_manager')
  noAgency = await createUser('ft-no-agency')
  truckB0 = await seedTruck(agencyB)
}

// ---------------------------------------------------------------------------
// Command wrappers and seeds
// ---------------------------------------------------------------------------
const FUEL_SQL = `SELECT public.agency_fuel_log_record($1::uuid, $2::date, $3::numeric, $4::numeric, $5::numeric, $6::numeric, $7::text, $8::text, $9::text, $10::text) AS r`
const TYRE_ADD_SQL = `SELECT public.agency_tyre_add($1::text, $2::text, $3::text, $4::date, $5::numeric, $6::text) AS r`
const EVT_SQL = `SELECT public.agency_tyre_event_record($1::uuid, $2::text, $3::uuid, $4::text, $5::numeric, $6::date, $7::text, $8::text) AS r`
const RETIRE_SQL = `SELECT public.agency_tyre_retire($1::uuid, $2::int) AS r`

/** Runs one command as `userId`. Resolves { r } on return, { raised } when the database raised. */
async function callOutcome(userId, sql, params) {
  try {
    const r = await asActor(userId, async () => parseJson((await db.query(sql, params)).rows[0].r))
    return { r }
  } catch (error) {
    return { raised: firstLine(error) }
  }
}

/** Fuel log. Defaults: 40 L at Rs 100/L, card, station and receipt set, 2025-06-01, fresh key. */
async function fuelLog(userId, o) {
  return callOutcome(userId, FUEL_SQL, [
    o.truck,
    o.filledOn ?? '2025-06-01',
    o.litres ?? 40,
    o.price ?? 100,
    o.total ?? 4000,
    o.odometer,
    'station' in o ? o.station : 'Pump 1',
    'payment' in o ? o.payment : 'card',
    'receipt' in o ? o.receipt : 'R-1',
    o.key ?? nx('fuel-key'),
  ])
}

async function tyreAdd(userId, o = {}) {
  return callOutcome(userId, TYRE_ADD_SQL, [
    o.serial ?? nx('TYR'),
    o.brand ?? 'MRF',
    o.size ?? '295/80R22.5',
    o.purchaseDate ?? '2025-05-01',
    o.cost ?? 12000,
    o.key ?? nx('tyre-key'),
  ])
}

async function tyreEvent(userId, o) {
  return callOutcome(userId, EVT_SQL, [
    o.tyre,
    o.event,
    o.truck ?? null,
    o.position ?? null,
    o.odometer ?? null,
    o.eventOn ?? '2025-06-01',
    o.notes ?? null,
    o.key ?? nx('evt-key'),
  ])
}

async function tyreRetire(userId, tyre, version) {
  return callOutcome(userId, RETIRE_SQL, [tyre, version])
}

/** Direct superuser seeds (bypass commands; the database triggers still apply). */
async function seedFuel({ agencyId, truckId, odometer, litres = 50, total = 5000, filledOn = '2025-06-01' }) {
  const id = uid()
  await su(
    `INSERT INTO public.agency_fuel_logs (id, agency_id, truck_id, filled_on, litres, price_per_litre, total_amount, odometer_km, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, 100, $6, $7, $8)`,
    [id, agencyId, truckId, filledOn, litres, total, odometer, nx('seed-fuel')]
  )
  return id
}

async function seedTyre({ agencyId, status = 'stock', truckId = null, position = null, serial }) {
  const id = uid()
  await su(
    `INSERT INTO public.agency_tyres (id, agency_id, serial_no, brand, size, purchase_date, cost, status, truck_id, position, idempotency_key)
     VALUES ($1, $2, $3, 'MRF', '295/80R22.5', '2025-05-01', 12000, $4, $5, $6, $7)`,
    [id, agencyId, serial ?? nx('SEED'), status, truckId, position, nx('seed-tyre')]
  )
  return id
}

async function seedEvent({ agencyId, tyreId, truckId = null, event, position = null, odometer = 1000 }) {
  const id = uid()
  await su(
    `INSERT INTO public.agency_tyre_events (id, agency_id, tyre_id, truck_id, event, position, odometer_km, event_on, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, $6, $7, '2025-06-01', $8)`,
    [id, agencyId, tyreId, truckId, event, position, odometer, nx('seed-evt')]
  )
  return id
}

async function tyreRow(id) {
  return suOne(`SELECT status, truck_id, position, version FROM public.agency_tyres WHERE id = $1`, [id])
}

async function countWhere(table, where, params) {
  return (await suOne(`SELECT count(*)::int AS n FROM public.${table} WHERE ${where}`, params)).n
}

/** Grant check for one command: authenticated and service_role yes, anon and PUBLIC no. */
async function rpcGrantFailures(sig, name) {
  const p = await suOne(
    `SELECT has_function_privilege('authenticated', $1, 'EXECUTE') AS auth_ok,
            has_function_privilege('service_role', $1, 'EXECUTE') AS svc_ok,
            has_function_privilege('anon', $1, 'EXECUTE') AS anon_ok`,
    [sig]
  )
  const grantees = (
    await su(
      `SELECT grantee FROM information_schema.routine_privileges
        WHERE routine_schema = 'public' AND routine_name = $1 AND privilege_type = 'EXECUTE'`,
      [name]
    )
  ).rows.map((r) => r.grantee)
  const failures = []
  if (p.auth_ok !== true) failures.push('authenticated cannot EXECUTE')
  if (p.svc_ok !== true) failures.push('service_role cannot EXECUTE')
  if (p.anon_ok !== false) failures.push('anon can EXECUTE')
  if (grantees.includes('PUBLIC')) failures.push('PUBLIC has EXECUTE')
  return failures
}

// ---------------------------------------------------------------------------
// Battery
// ---------------------------------------------------------------------------
async function main() {
  await db.exec(BOOTSTRAP)
  const applied = await applyMigrations()
  expect(applied.includes(FT_FILE), `migration ${FT_FILE} was not applied`)
  await setupFixtures()

  // ----- Schema ------------------------------------------------------------
  await testCase('F01. three tables exist with RLS enabled', async () => {
    const r = await suOne(
      `SELECT bool_and(c.relrowsecurity) AS rls, count(*)::int AS n
         FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
        WHERE ns.nspname = 'public' AND c.relname IN ('agency_fuel_logs', 'agency_tyres', 'agency_tyre_events')`
    )
    expect(r.n === 3 && r.rls === true, `tables ${r.n}, rls ${r.rls}`)
  })

  await testCase('F02. check constraints refuse bad fuel, money, tyre state and event shape', async () => {
    const t = await seedTruck(agencyA)
    const tyre = await seedTyre({ agencyId: agencyA })
    await gather([
      ['litres zero', () => expectRaises(su(`INSERT INTO public.agency_fuel_logs (agency_id, truck_id, filled_on, litres, price_per_litre, total_amount, odometer_km, idempotency_key) VALUES ($1,$2,'2025-06-01',0,100,100,1,$3)`, [agencyA, t, nx('c')]), 'violates check constraint')],
      ['negative total', () => expectRaises(su(`INSERT INTO public.agency_fuel_logs (agency_id, truck_id, filled_on, litres, price_per_litre, total_amount, odometer_km, idempotency_key) VALUES ($1,$2,'2025-06-01',10,100,-1,1,$3)`, [agencyA, t, nx('c')]), 'violates check constraint')],
      ['negative tyre cost', () => expectRaises(su(`INSERT INTO public.agency_tyres (agency_id, serial_no, brand, size, purchase_date, cost, idempotency_key) VALUES ($1,$2,'MRF','10R20','2025-05-01',-5,$3)`, [agencyA, nx('neg'), nx('c')]), 'violates check constraint')],
      ['fitted without truck', () => expectRaises(su(`INSERT INTO public.agency_tyres (agency_id, serial_no, brand, size, purchase_date, status, idempotency_key) VALUES ($1,$2,'MRF','10R20','2025-05-01','fitted',$3)`, [agencyA, nx('ft'), nx('c')]), 'violates check constraint')],
      ['retread with a truck', () => expectRaises(su(`INSERT INTO public.agency_tyre_events (agency_id, tyre_id, truck_id, event, odometer_km, event_on, idempotency_key) VALUES ($1,$2,$3,'retread',1,'2025-06-01',$4)`, [agencyA, tyre, t, nx('c')]), 'violates check constraint')],
      ['fit without position', () => expectRaises(su(`INSERT INTO public.agency_tyre_events (agency_id, tyre_id, truck_id, event, odometer_km, event_on, idempotency_key) VALUES ($1,$2,$3,'fit',1,'2025-06-01',$4)`, [agencyA, tyre, t, nx('c')]), 'violates check constraint')],
    ])
  })

  // ----- Read isolation ----------------------------------------------------
  await testCase('F03. owner and every active staff scope read their agency; others, revoked, suspended and no-agency read nothing', async () => {
    const t = await seedTruck(agencyA)
    await seedFuel({ agencyId: agencyA, truckId: t, odometer: 10 })
    await seedTyre({ agencyId: agencyA })
    const readers = [ownerA, fleetA, financeA, dispatcherA, viewerA]
    const denied = [ownerB, revokedA, suspendedStaffS, noAgency]
    const failures = []
    for (const who of readers) {
      for (const table of ['agency_fuel_logs', 'agency_tyres']) {
        const n = await visibleCount(who, table, agencyA)
        if (n < 1) failures.push(`reader cannot see ${table}`)
      }
    }
    for (const who of denied) {
      for (const table of ['agency_fuel_logs', 'agency_tyres', 'agency_tyre_events']) {
        const n = await visibleCount(who, table, agencyA)
        if (n !== 0) failures.push(`${table} leaked ${n} rows`)
      }
    }
    expect(failures.length === 0, failures.join('; '))
  })

  await testCase('F04. anon reads nothing (denied or zero rows)', async () => {
    const leaked = []
    for (const table of ['agency_fuel_logs', 'agency_tyres', 'agency_tyre_events']) {
      try {
        const r = await asAnon(`SELECT count(*)::int AS n FROM public.${table}`)
        if (r.rows[0].n !== 0) leaked.push(table)
      } catch {
        // permission denied is an acceptable "no access" outcome
      }
    }
    expect(leaked.length === 0, `anon can read: ${leaked.join(', ')}`)
  })

  await testCase('F05. authenticated has no direct INSERT, UPDATE or DELETE on any of the three tables', async () => {
    const t = await seedTruck(agencyA)
    const fuel = await seedFuel({ agencyId: agencyA, truckId: t, odometer: 5 })
    const tyre = await seedTyre({ agencyId: agencyA })
    const evt = await seedEvent({ agencyId: agencyA, tyreId: tyre, event: 'retread' })
    const checks = [
      ['fuel insert', `INSERT INTO public.agency_fuel_logs (agency_id, truck_id, filled_on, litres, price_per_litre, total_amount, odometer_km, idempotency_key) VALUES ($1,$2,'2025-06-01',1,1,1,1,'direct')`, [agencyA, t]],
      ['fuel update', `UPDATE public.agency_fuel_logs SET litres = 2 WHERE id = $1`, [fuel]],
      ['fuel delete', `DELETE FROM public.agency_fuel_logs WHERE id = $1`, [fuel]],
      ['tyre insert', `INSERT INTO public.agency_tyres (agency_id, serial_no, brand, size, purchase_date, idempotency_key) VALUES ($1,'direct','a','b','2025-05-01','direct')`, [agencyA]],
      ['tyre update', `UPDATE public.agency_tyres SET brand = 'x' WHERE id = $1`, [tyre]],
      ['event insert', `INSERT INTO public.agency_tyre_events (agency_id, tyre_id, event, odometer_km, event_on, idempotency_key) VALUES ($1,$2,'retread',NULL,'2025-06-01','direct')`, [agencyA, tyre]],
      ['event delete', `DELETE FROM public.agency_tyre_events WHERE id = $1`, [evt]],
    ]
    const failures = []
    for (const [label, sql, params] of checks) {
      const out = await dmlOutcome(ownerA, sql, params)
      if (!(out.error && out.error.includes('permission denied'))) failures.push(`${label}: ${JSON.stringify(out.error ?? 'succeeded')}`)
    }
    expect(failures.length === 0, failures.join('; '))
  })

  // ----- Fuel commands -----------------------------------------------------
  await testCase('F06. fuel log: owner records, same key and payload replays, same key other payload is refused', async () => {
    const t = await seedTruck(agencyA)
    const key = nx('fuel-idem')
    const first = await fuelLog(ownerA, { truck: t, odometer: 1000, key })
    expect(first.r && first.r.ok === true && first.r.replay === false, `first: ${JSON.stringify(first.r ?? first.raised)}`)
    const again = await fuelLog(ownerA, { truck: t, odometer: 1000, key })
    expect(again.r && again.r.ok === true && again.r.replay === true && again.r.log_id === first.r.log_id, `replay: ${JSON.stringify(again.r ?? again.raised)}`)
    const other = await fuelLog(ownerA, { truck: t, odometer: 1000, key, litres: 41 })
    expectResult(other.r, 'idempotency_key_reused')
    expect((await countWhere('agency_fuel_logs', 'truck_id = $1', [t])) === 1, 'replay or reuse created a second row')
  })

  await testCase('F07. fuel log: fleet and finance write, dispatcher and viewer get forbidden_scope, revoked and suspended and no-agency are refused', async () => {
    const t = await seedTruck(agencyA)
    const fleet = await fuelLog(fleetA, { truck: t, odometer: 100 })
    const finance = await fuelLog(financeA, { truck: t, odometer: 200 })
    const dispatcher = await fuelLog(dispatcherA, { truck: t, odometer: 300 })
    const viewer = await fuelLog(viewerA, { truck: t, odometer: 400 })
    const revoked = await fuelLog(revokedA, { truck: t, odometer: 500 })
    const suspended = await fuelLog(suspendedStaffS, { truck: t, odometer: 600 })
    const none = await fuelLog(noAgency, { truck: t, odometer: 700 })
    await gather([
      ['fleet accepted', async () => expect(fleet.r && fleet.r.ok === true, JSON.stringify(fleet.r ?? fleet.raised))],
      ['finance accepted', async () => expect(finance.r && finance.r.ok === true, JSON.stringify(finance.r ?? finance.raised))],
      ['dispatcher forbidden', async () => expectResult(dispatcher.r, 'forbidden_scope')],
      ['viewer forbidden', async () => expectResult(viewer.r, 'forbidden_scope')],
      ['revoked refused', async () => expect(Boolean(revoked.raised) || (revoked.r && revoked.r.ok === false), `revoked got ${JSON.stringify(revoked)}`)],
      ['suspended refused', async () => expect(suspended.raised && suspended.raised.includes('Agency approval is required.'), `suspended got ${JSON.stringify(suspended)}`)],
      ['no agency refused', async () => expect(none.raised && none.raised.includes('No agency profile found'), `none got ${JSON.stringify(none)}`)],
      ['only two rows written', async () => expect((await countWhere('agency_fuel_logs', 'truck_id = $1', [t])) === 2, 'unexpected row count')],
    ])
  })

  await testCase('F08. fuel log: refusals for litres, price, amounts, dates, odometer, text, payment mode and truck', async () => {
    const t = await seedTruck(agencyA)
    await fuelLog(ownerA, { truck: t, odometer: 1000 })
    const cases = [
      ['invalid_litres low', { litres: 0.5 }, 'invalid_litres'],
      ['invalid_litres high', { litres: 1001 }, 'invalid_litres'],
      ['invalid_price', { price: -1 }, 'invalid_price'],
      ['invalid_amount', { total: -1 }, 'invalid_amount'],
      ['future_date', { filledOn: isoOffset(3) }, 'future_date'],
      ['date_too_old', { filledOn: isoOffset(-6 * 365) }, 'date_too_old'],
      ['invalid_odometer', { odometer: -5 }, 'invalid_odometer'],
      ['station_too_long', { station: 'x'.repeat(121) }, 'station_too_long'],
      ['receipt_too_long', { receipt: 'r'.repeat(61) }, 'receipt_too_long'],
      ['invalid_payment_mode', { payment: 'bitcoin' }, 'invalid_payment_mode'],
      ['idempotency_key_required', { key: '   ' }, 'idempotency_key_required'],
    ]
    const failures = []
    for (const [label, over, code] of cases) {
      const out = await fuelLog(ownerA, { truck: t, odometer: 2000, ...over })
      try {
        expectResult(out.r, code)
      } catch (e) {
        failures.push(`${label}: ${firstLine(e)}`)
      }
    }
    const foreign = await fuelLog(ownerA, { truck: truckB0, odometer: 2000 })
    try {
      expectResult(foreign.r, 'truck_not_found')
    } catch (e) {
      failures.push(`foreign truck: ${firstLine(e)}`)
    }
    expect(failures.length === 0, failures.join(' ; '))
  })

  await testCase('F09. fuel odometer is strictly increasing per truck, with a 5,000 km step limit', async () => {
    const t = await seedTruck(agencyA)
    const seq0 = [
      ['first fill', 1000, 'ok'],
      ['same reading', 1000, 'odometer_not_increasing'],
      ['lower reading', 900, 'odometer_not_increasing'],
      ['next fill', 2000, 'ok'],
      ['jump above 5000', 7001, 'odometer_jump_too_large'],
      ['jump of exactly 5000', 7000, 'ok'],
    ]
    const failures = []
    for (const [label, odo, expected] of seq0) {
      const out = await fuelLog(ownerA, { truck: t, odometer: odo })
      if (expected === 'ok') {
        if (!(out.r && out.r.ok === true)) failures.push(`${label}: ${JSON.stringify(out.r ?? out.raised)}`)
      } else {
        try {
          expectResult(out.r, expected)
        } catch (e) {
          failures.push(`${label}: ${firstLine(e)}`)
        }
      }
    }
    const prev = await fuelLog(ownerA, { truck: t, odometer: 6000 })
    if (!(prev.r && prev.r.previous_km === 7000)) failures.push(`previous_km not reported: ${JSON.stringify(prev.r)}`)
    expect(failures.length === 0, failures.join(' ; '))
  })

  await testCase('F10. fuel odometer backstop: a direct insert below the truck maximum is refused by the database', async () => {
    const t = await seedTruck(agencyA)
    await seedFuel({ agencyId: agencyA, truckId: t, odometer: 1500 })
    await expectRaises(seedFuel({ agencyId: agencyA, truckId: t, odometer: 1500 }), 'agency_fuel_logs_odometer_not_increasing')
    await expectRaises(seedFuel({ agencyId: agencyA, truckId: t, odometer: 1600 + 5001 }), 'agency_fuel_logs_odometer_jump_too_large')
  })

  await testCase('F11. fuel logs are append-only for every role, service_role included', async () => {
    const t = await seedTruck(agencyA)
    const id = await seedFuel({ agencyId: agencyA, truckId: t, odometer: 50 })
    const viaService = await asServiceRole(`UPDATE public.agency_fuel_logs SET litres = 2 WHERE id = $1`, [id])
    const viaDelete = await asServiceRole(`DELETE FROM public.agency_fuel_logs WHERE id = $1`, [id])
    const failures = []
    if (!(viaService.error && viaService.error.includes('append_only'))) failures.push(`service update: ${JSON.stringify(viaService.error ?? 'succeeded')}`)
    if (!(viaDelete.error && viaDelete.error.includes('append_only'))) failures.push(`service delete: ${JSON.stringify(viaDelete.error ?? 'succeeded')}`)
    try {
      await expectRaises(su(`UPDATE public.agency_fuel_logs SET litres = 2 WHERE id = $1`, [id]), 'append_only')
    } catch (e) {
      failures.push(`super update: ${firstLine(e)}`)
    }
    try {
      await expectRaises(su(`TRUNCATE public.agency_fuel_logs CASCADE`), 'append_only')
    } catch (e) {
      failures.push(`truncate: ${firstLine(e)}`)
    }
    const row = await suOne(`SELECT litres::text AS l FROM public.agency_fuel_logs WHERE id = $1`, [id])
    expect(row && Number(row.l) === 50, 'fuel row changed or removed')
    expect(failures.length === 0, failures.join(' ; '))
  })

  // ----- Tyre commands -----------------------------------------------------
  await testCase('F12. tyre add: owner and fleet add, replay and key reuse, duplicate serial, bad fields, dispatcher forbidden', async () => {
    const key = nx('tyre-idem')
    const serial = nx('SN')
    const first = await tyreAdd(ownerA, { serial, key })
    expect(first.r && first.r.ok === true && first.r.replay === false, `first: ${JSON.stringify(first.r ?? first.raised)}`)
    const again = await tyreAdd(ownerA, { serial, key })
    expect(again.r && again.r.replay === true && again.r.tyre_id === first.r.tyre_id, 'replay not recognised')
    expectResult((await tyreAdd(ownerA, { serial, key, cost: 1 })).r, 'idempotency_key_reused')
    expectResult((await tyreAdd(ownerA, { serial, key: nx('k') })).r, 'serial_exists')
    const fleet = await tyreAdd(fleetA, {})
    expect(fleet.r && fleet.r.ok === true, `fleet add: ${JSON.stringify(fleet.r ?? fleet.raised)}`)
    expectResult((await tyreAdd(dispatcherA, {})).r, 'forbidden_scope')
    const bad = []
    for (const o of [{ serial: '   ' }, { brand: '' }, { size: '' }, { cost: -1 }, { purchaseDate: isoOffset(3) }, { purchaseDate: isoOffset(-6 * 365) }]) {
      bad.push(await tyreAdd(ownerA, o))
    }
    const expectedCodes = ['serial_required', 'brand_required', 'size_required', 'invalid_amount', 'future_date', 'date_too_old']
    const failures = []
    bad.forEach((out, i) => {
      if (!(out.r && out.r.ok === false && out.r.error === expectedCodes[i])) failures.push(`${expectedCodes[i]}: ${JSON.stringify(out.r ?? out.raised)}`)
    })
    expect(failures.length === 0, failures.join(' ; '))
  })

  await testCase('F13. a tyre is fitted on one truck at a time, and a fitted tyre cannot be fitted again', async () => {
    const t1 = await seedTruck(agencyA)
    const t2 = await seedTruck(agencyA)
    const tyre = (await tyreAdd(ownerA, {})).r.tyre_id
    const first = await tyreEvent(ownerA, { tyre, event: 'fit', truck: t1, position: 'FL', odometer: 1000 })
    expect(first.r && first.r.ok === true && first.r.status === 'fitted', `fit: ${JSON.stringify(first.r ?? first.raised)}`)
    const row = await tyreRow(tyre)
    expect(row.status === 'fitted' && row.truck_id === t1 && row.position === 'FL', `row after fit ${JSON.stringify(row)}`)
    expectResult((await tyreEvent(ownerA, { tyre, event: 'fit', truck: t1, position: 'FR', odometer: 1100 })).r, 'tyre_already_fitted')
    expectResult((await tyreEvent(ownerA, { tyre, event: 'fit', truck: t2, position: 'FL', odometer: 1100 })).r, 'tyre_already_fitted')
    expect((await tyreRow(tyre)).truck_id === t1, 'tyre moved trucks without a removal')
  })

  await testCase('F14. one tyre per position on a truck while fitted', async () => {
    const t1 = await seedTruck(agencyA)
    const a = (await tyreAdd(ownerA, {})).r.tyre_id
    const b = (await tyreAdd(ownerA, {})).r.tyre_id
    await tyreEvent(ownerA, { tyre: a, event: 'fit', truck: t1, position: 'FL', odometer: 100 })
    expectResult((await tyreEvent(ownerA, { tyre: b, event: 'fit', truck: t1, position: 'FL', odometer: 100 })).r, 'position_occupied')
    const ok = await tyreEvent(ownerA, { tyre: b, event: 'fit', truck: t1, position: 'FR', odometer: 100 })
    expect(ok.r && ok.r.ok === true, `other position refused: ${JSON.stringify(ok.r ?? ok.raised)}`)
    await expectRaises(seedTyre({ agencyId: agencyA, status: 'fitted', truckId: t1, position: 'FR' }), 'agency_tyres_fitted_position_key')
  })

  await testCase('F15. rotate moves a fitted tyre to a free position on its own truck only', async () => {
    const t1 = await seedTruck(agencyA)
    const t2 = await seedTruck(agencyA)
    const a = (await tyreAdd(ownerA, {})).r.tyre_id
    const b = (await tyreAdd(ownerA, {})).r.tyre_id
    await tyreEvent(ownerA, { tyre: a, event: 'fit', truck: t1, position: 'FL', odometer: 100 })
    await tyreEvent(ownerA, { tyre: b, event: 'fit', truck: t1, position: 'FR', odometer: 100 })
    expectResult((await tyreEvent(ownerA, { tyre: a, event: 'rotate', truck: t2, position: 'RL', odometer: 150 })).r, 'tyre_not_on_truck')
    expectResult((await tyreEvent(ownerA, { tyre: a, event: 'rotate', truck: t1, position: 'FR', odometer: 150 })).r, 'position_occupied')
    const ok = await tyreEvent(ownerA, { tyre: a, event: 'rotate', truck: t1, position: 'RL', odometer: 150 })
    expect(ok.r && ok.r.ok === true && ok.r.status === 'fitted', `rotate: ${JSON.stringify(ok.r ?? ok.raised)}`)
    const row = await tyreRow(a)
    expect(row.position === 'RL' && row.truck_id === t1, `rotate did not move the tyre: ${JSON.stringify(row)}`)
  })

  await testCase('F16. remove returns a tyre to stock, after which it can be fitted on another truck', async () => {
    const t1 = await seedTruck(agencyA)
    const t2 = await seedTruck(agencyA)
    const a = (await tyreAdd(ownerA, {})).r.tyre_id
    await tyreEvent(ownerA, { tyre: a, event: 'fit', truck: t1, position: 'FL', odometer: 100 })
    const removed = await tyreEvent(ownerA, { tyre: a, event: 'remove', truck: t1, odometer: 300 })
    expect(removed.r && removed.r.ok === true && removed.r.status === 'stock', `remove: ${JSON.stringify(removed.r ?? removed.raised)}`)
    const row = await tyreRow(a)
    expect(row.status === 'stock' && row.truck_id === null && row.position === null, `row after remove ${JSON.stringify(row)}`)
    expectResult((await tyreEvent(ownerA, { tyre: a, event: 'remove', truck: t1, odometer: 310 })).r, 'tyre_not_on_truck')
    const refit = await tyreEvent(ownerA, { tyre: a, event: 'fit', truck: t2, position: 'FL', odometer: 300 })
    expect(refit.r && refit.r.ok === true, `refit on other truck: ${JSON.stringify(refit.r ?? refit.raised)}`)
  })

  await testCase('F17. puncture keeps a tyre fitted; it needs the tyre on that truck and an odometer', async () => {
    const t1 = await seedTruck(agencyA)
    const a = (await tyreAdd(ownerA, {})).r.tyre_id
    const stock = (await tyreAdd(ownerA, {})).r.tyre_id
    await tyreEvent(ownerA, { tyre: a, event: 'fit', truck: t1, position: 'FL', odometer: 100 })
    const punct = await tyreEvent(ownerA, { tyre: a, event: 'puncture', truck: t1, odometer: 120, notes: 'Nail on NH48' })
    expect(punct.r && punct.r.ok === true && punct.r.status === 'fitted', `puncture: ${JSON.stringify(punct.r ?? punct.raised)}`)
    expectResult((await tyreEvent(ownerA, { tyre: stock, event: 'puncture', truck: t1, odometer: 120 })).r, 'tyre_not_on_truck')
    expectResult((await tyreEvent(ownerA, { tyre: a, event: 'puncture', truck: t1 })).r, 'invalid_odometer')
    expect((await tyreRow(a)).status === 'fitted', 'puncture changed the fit')
  })

  await testCase('F18. retread needs a tyre in stock and leaves it in stock', async () => {
    const t1 = await seedTruck(agencyA)
    const fitted = (await tyreAdd(ownerA, {})).r.tyre_id
    const stock = (await tyreAdd(ownerA, {})).r.tyre_id
    await tyreEvent(ownerA, { tyre: fitted, event: 'fit', truck: t1, position: 'FL', odometer: 100 })
    expectResult((await tyreEvent(ownerA, { tyre: fitted, event: 'retread' })).r, 'tyre_not_in_stock')
    const ok = await tyreEvent(ownerA, { tyre: stock, event: 'retread', notes: 'Retreaded at vendor' })
    expect(ok.r && ok.r.ok === true && ok.r.status === 'stock', `retread: ${JSON.stringify(ok.r ?? ok.raised)}`)
    expect((await tyreRow(stock)).status === 'stock', 'retread changed the status')
  })

  await testCase('F19. retire needs a tyre in stock, is repeatable, and a retired tyre cannot be fitted or retreaded', async () => {
    const t1 = await seedTruck(agencyA)
    const fitted = (await tyreAdd(ownerA, {})).r.tyre_id
    const stock = (await tyreAdd(ownerA, {})).r.tyre_id
    await tyreEvent(ownerA, { tyre: fitted, event: 'fit', truck: t1, position: 'FL', odometer: 100 })
    expectResult((await tyreRetire(ownerA, fitted, 2)).r, 'tyre_fitted')
    expectResult((await tyreRetire(ownerA, stock, 99)).r, 'version_conflict')
    const v = (await tyreRow(stock)).version
    const ok = await tyreRetire(ownerA, stock, v)
    expect(ok.r && ok.r.ok === true && ok.r.replay === false, `retire: ${JSON.stringify(ok.r ?? ok.raised)}`)
    const again = await tyreRetire(ownerA, stock, v)
    expect(again.r && again.r.ok === true && again.r.replay === true, 'repeat retire not a no-op')
    expect((await tyreRow(stock)).status === 'retired', 'tyre not retired')
    expectResult((await tyreEvent(ownerA, { tyre: stock, event: 'fit', truck: t1, position: 'RR', odometer: 500 })).r, 'tyre_retired')
    expectResult((await tyreEvent(ownerA, { tyre: stock, event: 'retread' })).r, 'tyre_retired')
  })

  await testCase('F20. a tyre odometer never goes back across its events', async () => {
    const t1 = await seedTruck(agencyA)
    const a = (await tyreAdd(ownerA, {})).r.tyre_id
    await tyreEvent(ownerA, { tyre: a, event: 'fit', truck: t1, position: 'FL', odometer: 1000 })
    expectResult((await tyreEvent(ownerA, { tyre: a, event: 'rotate', truck: t1, position: 'RL', odometer: 900 })).r, 'odometer_before_last_event')
    const ok = await tyreEvent(ownerA, { tyre: a, event: 'rotate', truck: t1, position: 'RL', odometer: 1000 })
    expect(ok.r && ok.r.ok === true, 'equal odometer should be allowed')
  })

  await testCase('F21. tyre event replay by key, key reuse refused, no duplicate row', async () => {
    const t1 = await seedTruck(agencyA)
    const a = (await tyreAdd(ownerA, {})).r.tyre_id
    const key = nx('evt-idem')
    const first = await tyreEvent(ownerA, { tyre: a, event: 'fit', truck: t1, position: 'FL', odometer: 100, key })
    expect(first.r && first.r.replay === false, `first: ${JSON.stringify(first.r ?? first.raised)}`)
    const again = await tyreEvent(ownerA, { tyre: a, event: 'fit', truck: t1, position: 'FL', odometer: 100, key })
    expect(again.r && again.r.replay === true && again.r.event_id === first.r.event_id, `replay: ${JSON.stringify(again.r ?? again.raised)}`)
    expectResult((await tyreEvent(ownerA, { tyre: a, event: 'fit', truck: t1, position: 'FL', odometer: 101, key })).r, 'idempotency_key_reused')
    expect((await countWhere('agency_tyre_events', 'tyre_id = $1', [a])) === 1, 'replay created a second event')
  })

  await testCase('F22. tyre and truck ids from another agency are refused as not found', async () => {
    const foreignTyre = (await tyreAdd(ownerA, {})).r.tyre_id
    const ownTruck = await seedTruck(agencyB)
    const bOwnTyre = (await tyreAdd(ownerB, {})).r.tyre_id
    const aTruck = await seedTruck(agencyA)
    await gather([
      ['B fits A tyre', async () => expectResult((await tyreEvent(ownerB, { tyre: foreignTyre, event: 'fit', truck: ownTruck, position: 'FL', odometer: 1 })).r, 'tyre_not_found')],
      ['B uses A truck', async () => expectResult((await tyreEvent(ownerB, { tyre: bOwnTyre, event: 'fit', truck: aTruck, position: 'FL', odometer: 1 })).r, 'truck_not_found')],
      ['B retires A tyre', async () => expectResult((await tyreRetire(ownerB, foreignTyre, 1)).r, 'tyre_not_found')],
      ['B cannot see A tyres', async () => expect((await visibleCount(ownerB, 'agency_tyres', agencyA)) === 0, 'B sees A tyres')],
    ])
  })

  await testCase('F23. state guard backstop: direct event inserts repeat the tyre rules inside the database', async () => {
    const t1 = await seedTruck(agencyA)
    const fitted = await seedTyre({ agencyId: agencyA, status: 'fitted', truckId: t1, position: 'FL' })
    const stock = await seedTyre({ agencyId: agencyA })
    const retired = await seedTyre({ agencyId: agencyA, status: 'retired' })
    await gather([
      ['fit on fitted', () => expectRaises(seedEvent({ agencyId: agencyA, tyreId: fitted, truckId: t1, event: 'fit', position: 'RR', odometer: 500 }), 'agency_tyre_events_tyre_already_fitted')],
      ['fit on retired', () => expectRaises(seedEvent({ agencyId: agencyA, tyreId: retired, truckId: t1, event: 'fit', position: 'RR', odometer: 500 }), 'agency_tyre_events_tyre_retired')],
      ['remove on stock', () => expectRaises(seedEvent({ agencyId: agencyA, tyreId: stock, truckId: t1, event: 'remove', odometer: 500 }), 'agency_tyre_events_tyre_not_on_truck')],
      ['retread on fitted', () => expectRaises(seedEvent({ agencyId: agencyA, tyreId: fitted, event: 'retread' }), 'agency_tyre_events_tyre_not_in_stock')],
    ])
  })

  await testCase('F24. tyre events are append-only for every role; tyres change only through commands', async () => {
    const tyre = await seedTyre({ agencyId: agencyA })
    const evt = await seedEvent({ agencyId: agencyA, tyreId: tyre, event: 'retread' })
    const failures = []
    const svcEvtUpd = await asServiceRole(`UPDATE public.agency_tyre_events SET notes = 'x' WHERE id = $1`, [evt])
    if (!(svcEvtUpd.error && svcEvtUpd.error.includes('append_only'))) failures.push(`service event update: ${JSON.stringify(svcEvtUpd.error ?? 'succeeded')}`)
    const svcEvtDel = await asServiceRole(`DELETE FROM public.agency_tyre_events WHERE id = $1`, [evt])
    if (!(svcEvtDel.error && svcEvtDel.error.includes('append_only'))) failures.push(`service event delete: ${JSON.stringify(svcEvtDel.error ?? 'succeeded')}`)
    const svcTyreUpd = await asServiceRole(`UPDATE public.agency_tyres SET brand = 'x' WHERE id = $1`, [tyre])
    if (!(svcTyreUpd.error && svcTyreUpd.error.includes('command_only'))) failures.push(`service tyre update: ${JSON.stringify(svcTyreUpd.error ?? 'succeeded')}`)
    const svcTyreDel = await asServiceRole(`DELETE FROM public.agency_tyres WHERE id = $1`, [tyre])
    if (!(svcTyreDel.error && svcTyreDel.error.includes('command_only'))) failures.push(`service tyre delete: ${JSON.stringify(svcTyreDel.error ?? 'succeeded')}`)
    try {
      await expectRaises(su(`DELETE FROM public.agency_tyre_events WHERE id = $1`, [evt]), 'append_only')
    } catch (e) {
      failures.push(`super event delete: ${firstLine(e)}`)
    }
    try {
      await expectRaises(su(`TRUNCATE public.agency_tyre_events CASCADE`), 'append_only')
    } catch (e) {
      failures.push(`truncate events: ${firstLine(e)}`)
    }
    const cmd = await tyreEvent(ownerA, { tyre, event: 'retread' })
    if (!(cmd.r && cmd.r.ok === true)) failures.push(`command blocked by guard: ${JSON.stringify(cmd.r ?? cmd.raised)}`)
    expect(failures.length === 0, failures.join(' ; '))
  })

  // ----- Subscription guard, grants, definitions ---------------------------
  await testCase('F25. every write command calls the subscription guard after scope resolution', async () => {
    const names = ['agency_fuel_log_record', 'agency_tyre_add', 'agency_tyre_event_record', 'agency_tyre_retire']
    const failures = []
    for (const name of names) {
      const r = await suOne(
        `SELECT prosrc FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace AND n.nspname = 'public' WHERE p.proname = $1`,
        [name]
      )
      if (!r) {
        failures.push(`${name} missing`)
        continue
      }
      const guardAt = r.prosrc.indexOf(`PERFORM public.agency_subscription_assert(v_agency_id, 'record_add', 0)`)
      const scopeAt = r.prosrc.indexOf('forbidden_scope')
      if (guardAt < 0) failures.push(`${name} has no guard`)
      else if (scopeAt < 0 || guardAt < scopeAt) failures.push(`${name} guard is not after scope resolution`)
    }
    expect(failures.length === 0, failures.join(' ; '))
  })

  await testCase('F26. with enforcement on, an expired agency is refused SB002 by every write command', async () => {
    const owner = await createUser('ft-expired')
    const agency = await createAgencyRow(owner, 'Fleet Care Expired', 'approved')
    const plan = await suOne(`SELECT id FROM public.subscription_plans WHERE name = 'Starter'`)
    expect(plan, 'Starter plan missing')
    await su(
      `INSERT INTO public.subscriptions (id, user_id, agency_id, plan_id, status, billing_cycle, current_period_start, current_period_end)
       VALUES ($1, $2, $3, $4, 'expired', 'monthly', now() - interval '60 days', now() - interval '30 days')`,
      [uid(), owner, agency, plan.id]
    )
    const truck = await seedTruck(agency)
    const tyre = await seedTyre({ agencyId: agency })
    const before = (await suOne(`SELECT enforcement_enabled AS e FROM public.platform_billing_settings LIMIT 1`))?.e ?? false
    await su(`UPDATE public.platform_billing_settings SET enforcement_enabled = true`)
    try {
      const fuel = await fuelLog(owner, { truck, odometer: 10 })
      const add = await tyreAdd(owner, {})
      const evt = await tyreEvent(owner, { tyre, event: 'retread' })
      const ret = await tyreRetire(owner, tyre, 1)
      const failures = []
      for (const [label, out] of [['fuel', fuel], ['tyre add', add], ['tyre event', evt], ['tyre retire', ret]]) {
        const got = out.raised ?? (out.r && out.r.code) ?? 'accepted'
        if (!String(got).startsWith('SB002')) failures.push(`${label}: ${got}`)
      }
      expect(failures.length === 0, failures.join(' ; '))
    } finally {
      await su(`UPDATE public.platform_billing_settings SET enforcement_enabled = $1`, [before])
    }
  })

  await testCase('F27. the four commands are executable by authenticated and service_role only; trigger functions by no API role', async () => {
    const sigs = [
      ['public.agency_fuel_log_record(uuid,date,numeric,numeric,numeric,numeric,text,text,text,text)', 'agency_fuel_log_record'],
      ['public.agency_tyre_add(text,text,text,date,numeric,text)', 'agency_tyre_add'],
      ['public.agency_tyre_event_record(uuid,text,uuid,text,numeric,date,text,text)', 'agency_tyre_event_record'],
      ['public.agency_tyre_retire(uuid,integer)', 'agency_tyre_retire'],
    ]
    const failures = []
    for (const [sig, name] of sigs) {
      const f = await rpcGrantFailures(sig, name)
      if (f.length) failures.push(`${name}: ${f.join(', ')}`)
    }
    for (const fn of ['agency_fleet_append_only_guard', 'agency_tyre_command_guard', 'agency_fuel_log_odometer_guard', 'agency_tyre_event_guard']) {
      const r = await suOne(
        `SELECT has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_ok, has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_ok
           FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace AND n.nspname = 'public' WHERE p.proname = $1`,
        [fn]
      )
      if (!r) failures.push(`${fn} missing`)
      else if (r.anon_ok !== false || r.auth_ok !== false) failures.push(`${fn} is executable by an API role`)
    }
    expect(failures.length === 0, failures.join(' ; '))
  })

  await testCase('F28. anon has no table privileges on the three tables', async () => {
    const r = await suOne(
      `SELECT bool_or(has_table_privilege('anon', c, p)) AS any_priv
         FROM unnest(ARRAY['public.agency_fuel_logs','public.agency_tyres','public.agency_tyre_events']) AS c,
              unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) AS p`
    )
    expect(r.any_priv === false, 'anon holds a table privilege on a fleet-care table')
  })

  // =========================================================================
  // Summary
  // =========================================================================
  const passed = results.filter((r) => r.pass).length
  const failed = results.filter((r) => !r.pass)
  console.log(`\n${passed}/${results.length} cases passed`)
  console.log(`${failed.length} failed`)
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
