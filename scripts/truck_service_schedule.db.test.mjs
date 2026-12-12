#!/usr/bin/env node
/**
 * #137 Preventive maintenance: a service schedule per truck (interval km/months, last service date/km).
 * PGlite battery on a REAL PostgreSQL engine. It replays every migration, then calls
 * agency_vehicle_set_service the way PostgREST does and checks:
 *   - SECURITY DEFINER with a pinned search_path, authenticated only;
 *   - the owner, a dispatcher and a fleet manager may set it (version bumps, values stored, all-null clears);
 *   - a viewer, a driver and another agency's owner are refused and nothing changes;
 *   - out-of-range intervals or odometer, a future date, and an interval without its last-service
 *     reading are refused and nothing changes;
 *   - a stale version is a version_conflict result; the table constraints hold for direct writes.
 *
 * Usage:  node scripts/truck_service_schedule.db.test.mjs   (from the repo root)
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BOOTSTRAP } from './_pgliteBootstrap.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(here, '..')
const PGLITE_BASE = join(REPO_ROOT, 'frontend', 'node_modules', '@electric-sql', 'pglite')
const MIGRATIONS_DIR = join(REPO_ROOT, 'supabase', 'migrations')
const MIGRATION_FILE = '20261212120000_truck_service_schedule.sql'
const MIGRATION_PRESENT = existsSync(join(MIGRATIONS_DIR, MIGRATION_FILE))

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

const short = (value) => String(JSON.stringify(value)).slice(0, 220)
const parseJson = (value) => (typeof value === 'string' ? JSON.parse(value) : value)

async function testCase(name, fn) {
  try {
    if (!MIGRATION_PRESENT) throw new Error(`red: migration ${MIGRATION_FILE} is missing`)
    await fn()
    record(name, true)
  } catch (error) {
    record(name, false, firstLine(error).slice(0, 240))
  }
}

async function applyMigrations() {
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
  for (const file of files) {
    try {
      await db.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'))
    } catch (error) {
      throw new Error(`migration ${file} failed: ${firstLine(error)}`)
    }
  }
  return files
}

let seq = 0
const uid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`

async function actAsService() {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, ['{}'])
}

async function su(sql, params = []) {
  await actAsService()
  return db.query(sql, params)
}

/** Runs one statement as `sub` (authenticated); resolves to the jsonb reply or {raised: message}. */
async function callAs(sub, sql, params = []) {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ sub, role: 'authenticated' })])
  await db.exec('SET ROLE authenticated')
  try {
    const result = await db.query(sql, params)
    return parseJson(result.rows[0].r)
  } catch (error) {
    return { raised: firstLine(error) }
  } finally {
    await actAsService()
  }
}

async function createUser(tag) {
  const id = uid()
  const email = `${tag}-${seq}@example.com`
  await su(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, '{}'::jsonb)`, [id, email])
  await su(`INSERT INTO public.users (id, email) VALUES ($1, $2)`, [id, email])
  return id
}

async function createAgency(userId, tag) {
  const id = uid()
  await su(
    `INSERT INTO public.transport_agencies (id, user_id, company_name, city, status, gstin, pan_number)
     VALUES ($1, $2, $3, 'Delhi', 'approved', $4, $5)`,
    [id, userId, `${tag} Transport Pvt Ltd`, `07ABCDE${1000 + seq}A1Z5`, `ABCDE${4000 + seq}Q`]
  )
  return id
}

async function seedStaff(agencyId, tag, scope) {
  const userId = await createUser(tag)
  await su(
    `INSERT INTO public.agency_memberships (id, agency_id, user_id, scope, status) VALUES ($1, $2, $3, $4, 'active')`,
    [uid(), agencyId, userId, scope]
  )
  return userId
}

async function seedDriverUser(agencyId, tag) {
  const userId = await createUser(tag)
  const driverId = uid()
  await su(
    `INSERT INTO public.drivers (id, user_id, full_name, phone, vehicle_type, status, is_online, pan_number)
     VALUES ($1, $2, $3, $4, 'eicher_14ft', 'approved', true, 'ABCDE1234F')`,
    [driverId, userId, `${tag} Driver`, `9${String(seq).padStart(9, '0')}`]
  )
  await su(
    `INSERT INTO public.agency_driver_employment (id, agency_id, driver_id, licence_number, licence_class, licence_expiry, status)
     VALUES ($1, $2, $3, $4, 'HGV', '2030-01-01', 'active')`,
    [uid(), agencyId, driverId, `DL-${tag}-${seq}`]
  )
  return userId
}

async function seedTruck(agencyId, payloadKg = null) {
  const id = uid()
  await su(
    `INSERT INTO public.agency_trucks (id, agency_id, vehicle_type, rc_number, payload_kg)
     VALUES ($1, $2, 'eicher_14ft', $3, $4)`,
    [id, agencyId, `DL01PL${String(seq).padStart(4, '0')}`, payloadKg]
  )
  return id
}

const truck = async (id) =>
  (await su(`SELECT service_interval_km, service_interval_months, to_char(last_service_on, 'YYYY-MM-DD') AS last_service_on,
                    last_service_km, version FROM public.agency_trucks WHERE id = $1`, [id])).rows[0]

const SET_SQL = `SELECT public.agency_vehicle_set_service($1::uuid, $2::int, $3::int, $4::int, $5::date, $6::int) AS r`

let ownerA, ownerB, agencyA, agencyB, dispatcherA, fleetA, viewerA, driverA

async function main() {
  await db.exec(BOOTSTRAP)
  const applied = await applyMigrations()
  console.log(`migrations applied: ${applied.length} (last=${applied[applied.length - 1]})`)
  console.log(`migration ${MIGRATION_FILE}: ${MIGRATION_PRESENT ? 'present' : 'MISSING'}`)

  ownerA = await createUser('sv-owner-a')
  agencyA = await createAgency(ownerA, 'Service A')
  ownerB = await createUser('sv-owner-b')
  agencyB = await createAgency(ownerB, 'Service B')
  dispatcherA = await seedStaff(agencyA, 'sv-dispatcher', 'dispatcher')
  fleetA = await seedStaff(agencyA, 'sv-fleet', 'fleet_manager')
  viewerA = await seedStaff(agencyA, 'sv-viewer', 'viewer')
  driverA = await seedDriverUser(agencyA, 'sv-driver')
  void agencyB

  await testCase('S01. agency_vehicle_set_service is SECURITY DEFINER, search_path pinned, authenticated only', async () => {
    const f = (
      await su(`SELECT p.prosecdef, array_to_string(p.proconfig, ',') AS cfg,
                       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_x,
                       has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_x
                  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                 WHERE n.nspname = 'public' AND p.proname = 'agency_vehicle_set_service'`)
    ).rows
    expect(f.length === 1, `expected one function, found ${f.length}`)
    expect(f[0].prosecdef === true, 'not SECURITY DEFINER')
    expect(/search_path=public/.test(f[0].cfg || ''), `search_path not pinned: ${f[0].cfg}`)
    expect(f[0].auth_x === true && f[0].anon_x === false, `grants ${short(f[0])}`)
  })

  await testCase('S02. the owner sets a km + months schedule, the version bumps, and all-null clears it', async () => {
    const t = await seedTruck(agencyA, 5000)
    const before = await truck(t)
    const r = await callAs(ownerA, SET_SQL, [t, before.version, 20000, 6, '2026-10-01', 150000])
    expect(r.ok === true && r.state === 'updated', `reply ${short(r)}`)
    const after = await truck(t)
    expect(after.service_interval_km === 20000 && after.service_interval_months === 6, `intervals ${short(after)}`)
    expect(after.last_service_on === '2026-10-01' && after.last_service_km === 150000, `last ${short(after)}`)
    expect(after.version === before.version + 1, `version ${before.version} -> ${after.version}`)
    const cleared = await callAs(ownerA, SET_SQL, [t, after.version, null, null, null, null])
    expect(cleared.ok === true, `clear ${short(cleared)}`)
    const empty = await truck(t)
    expect(empty.service_interval_km === null && empty.last_service_on === null, `not cleared ${short(empty)}`)
  })

  await testCase('S03. a dispatcher and a fleet manager may set the schedule', async () => {
    const t = await seedTruck(agencyA, 5000)
    let v = (await truck(t)).version
    const r1 = await callAs(dispatcherA, SET_SQL, [t, v, 15000, null, null, 1000])
    expect(r1.ok === true, `dispatcher ${short(r1)}`)
    v = (await truck(t)).version
    const r2 = await callAs(fleetA, SET_SQL, [t, v, null, 3, '2026-11-01', null])
    expect(r2.ok === true, `fleet manager ${short(r2)}`)
    expect((await truck(t)).service_interval_months === 3, 'months not stored')
  })

  await testCase("S04. a viewer, a driver and another agency's owner are refused and nothing changes", async () => {
    const t = await seedTruck(agencyA, 5000)
    const before = await truck(t)
    for (const [label, who] of [['viewer', viewerA], ['driver', driverA], ['other owner', ownerB]]) {
      const r = await callAs(who, SET_SQL, [t, before.version, 20000, null, null, 1000])
      expect(r.raised && r.ok === undefined, `${label} was not refused: ${short(r)}`)
    }
    const after = await truck(t)
    expect(after.service_interval_km === null && after.version === before.version, `changed: ${short(after)}`)
  })

  await testCase('S05. bad values are refused with a plain message and nothing changes', async () => {
    const t = await seedTruck(agencyA, 5000)
    const before = await truck(t)
    const cases = [
      [[499, null, null, 1000], 'Service interval must be between 500 and 200000 km.'],
      [[200001, null, null, 1000], 'Service interval must be between 500 and 200000 km.'],
      [[null, 0, '2026-10-01', null], 'Service interval must be between 1 and 36 months.'],
      [[null, 37, '2026-10-01', null], 'Service interval must be between 1 and 36 months.'],
      [[null, 6, '2099-01-01', null], 'Last service date cannot be in the future.'],
      [[20000, null, null, -1], 'Last service odometer must be between 0 and 5000000 km.'],
      [[20000, null, null, null], 'Enter the odometer at the last service to use a km interval.'],
      [[null, 6, null, null], 'Enter the last service date to use a months interval.'],
    ]
    for (const [args, message] of cases) {
      const r = await callAs(ownerA, SET_SQL, [t, before.version, ...args])
      expect(r.raised === message, `${short(args)}: ${short(r)}`)
    }
    const after = await truck(t)
    expect(after.version === before.version && after.service_interval_km === null, `changed: ${short(after)}`)
  })

  await testCase('S06. a stale expected version is a version_conflict result with nothing written', async () => {
    const t = await seedTruck(agencyA, 5000)
    const before = await truck(t)
    const r = await callAs(ownerA, SET_SQL, [t, before.version + 3, 20000, null, null, 1000])
    expect(r.ok === false && r.error === 'version_conflict' && r.current_version === before.version, `reply ${short(r)}`)
    expect((await truck(t)).service_interval_km === null, 'written despite conflict')
  })

  await testCase('S07. the table constraints refuse out-of-range values written directly', async () => {
    const t = await seedTruck(agencyA, 5000)
    for (const [col, val] of [['service_interval_km', 100], ['service_interval_months', 40], ['last_service_km', -5]]) {
      let refused = false
      try {
        await su(`UPDATE public.agency_trucks SET ${col} = $1 WHERE id = $2`, [val, t])
      } catch {
        refused = true
      }
      expect(refused, `${col}=${val} was accepted`)
    }
  })

  const failed = results.filter((r) => !r.pass)
  console.log(`\n${results.length - failed.length}/${results.length} cases passed`)
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('FATAL', error)
  process.exit(1)
})
