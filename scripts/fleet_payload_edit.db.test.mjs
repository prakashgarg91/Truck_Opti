#!/usr/bin/env node
/**
 * OPS-1: trucks added in the app must carry a payload, and authorised staff must be able to correct it.
 * PGlite battery on a REAL PostgreSQL engine.
 *
 * It replays every migration, then calls the fleet RPCs the way PostgREST does (`SET ROLE authenticated`
 * with the caller's sub in request.jwt.claims) and checks:
 *   - agency_vehicle_set_payload is SECURITY DEFINER with a pinned search_path, authenticated only;
 *   - the owner, a dispatcher and a fleet manager of the truck's agency may set its payload (version bumps);
 *   - a viewer or finance member, another agency's owner and a driver are refused, and nothing changes;
 *   - a payload that is missing, zero, negative or above 60,000 kg is refused, and nothing changes;
 *   - a stale expected version is a version_conflict result with nothing written;
 *   - agency_vehicle_create fills payload_kg from the truck catalog when none is given, keeps a given one,
 *     and refuses an out-of-range payload.
 *
 * Usage:  node scripts/fleet_payload_edit.db.test.mjs   (from the repo root)
 * Exit 0 = every case passed; any failure exits 1.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BOOTSTRAP } from './_pgliteBootstrap.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(here, '..')
const PGLITE_BASE = join(REPO_ROOT, 'frontend', 'node_modules', '@electric-sql', 'pglite')
const MIGRATIONS_DIR = join(REPO_ROOT, 'supabase', 'migrations')
const MIGRATION_FILE = '20261210050000_fleet_payload_edit.sql'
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
  (await su(`SELECT payload_kg::float8 AS payload_kg, version FROM public.agency_trucks WHERE id = $1`, [id])).rows[0]

const SET_SQL = `SELECT public.agency_vehicle_set_payload($1::uuid, $2::int, $3::numeric) AS r`
const CREATE_SQL = `SELECT public.agency_vehicle_create($1::text, $2::text, p_payload_kg => $3::numeric) AS r`

let ownerA, ownerB, agencyA, agencyB, dispatcherA, fleetA, viewerA, financeA, driverA

async function main() {
  await db.exec(BOOTSTRAP)
  const applied = await applyMigrations()
  console.log(`migrations applied: ${applied.length} (last=${applied[applied.length - 1]})`)
  console.log(`migration ${MIGRATION_FILE}: ${MIGRATION_PRESENT ? 'present' : 'MISSING'}`)

  ownerA = await createUser('pl-owner-a')
  agencyA = await createAgency(ownerA, 'Payload A')
  ownerB = await createUser('pl-owner-b')
  agencyB = await createAgency(ownerB, 'Payload B')
  dispatcherA = await seedStaff(agencyA, 'pl-dispatcher', 'dispatcher')
  fleetA = await seedStaff(agencyA, 'pl-fleet', 'fleet_manager')
  viewerA = await seedStaff(agencyA, 'pl-viewer', 'viewer')
  financeA = await seedStaff(agencyA, 'pl-finance', 'finance')
  driverA = await seedDriverUser(agencyA, 'pl-driver')

  await testCase('P01. agency_vehicle_set_payload is SECURITY DEFINER, search_path pinned, authenticated only', async () => {
    const f = (
      await su(`SELECT p.prosecdef, array_to_string(p.proconfig, ',') AS cfg,
                       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_x,
                       has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_x
                  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                 WHERE n.nspname = 'public' AND p.proname = 'agency_vehicle_set_payload'`)
    ).rows
    expect(f.length === 1, `expected one function, found ${f.length}`)
    expect(f[0].prosecdef === true, 'not SECURITY DEFINER')
    expect(/search_path=public/.test(f[0].cfg || ''), `search_path not pinned: ${f[0].cfg}`)
    expect(f[0].auth_x === true && f[0].anon_x === false, `grants ${short(f[0])}`)
  })

  await testCase('P02. the owner sets the payload of their own truck and the version bumps', async () => {
    const t = await seedTruck(agencyA)
    const before = await truck(t)
    const r = await callAs(ownerA, SET_SQL, [t, before.version, 4200])
    expect(r.ok === true && r.state === 'updated', `reply ${short(r)}`)
    const after = await truck(t)
    expect(after.payload_kg === 4200, `payload ${after.payload_kg}`)
    expect(after.version === before.version + 1, `version ${before.version} -> ${after.version}`)
    expect(Number(r.vehicle.payload_kg) === 4200 && r.version === after.version, `reply vehicle ${short(r)}`)
  })

  await testCase('P03. a dispatcher and a fleet manager of the same agency may set the payload', async () => {
    const t = await seedTruck(agencyA)
    let v = (await truck(t)).version
    const r1 = await callAs(dispatcherA, SET_SQL, [t, v, 3900])
    expect(r1.ok === true, `dispatcher ${short(r1)}`)
    v = (await truck(t)).version
    const r2 = await callAs(fleetA, SET_SQL, [t, v, 3950.5])
    expect(r2.ok === true, `fleet manager ${short(r2)}`)
    expect((await truck(t)).payload_kg === 3950.5, 'payload not stored')
  })

  await testCase('P04. a viewer, a finance member and a driver of the agency are refused and nothing changes', async () => {
    const t = await seedTruck(agencyA, 1000)
    const before = await truck(t)
    for (const [label, who] of [['viewer', viewerA], ['finance', financeA], ['driver', driverA]]) {
      const r = await callAs(who, SET_SQL, [t, before.version, 5000])
      expect(r.raised && r.ok === undefined, `${label} was not refused: ${short(r)}`)
    }
    const after = await truck(t)
    expect(after.payload_kg === 1000 && after.version === before.version, `changed: ${short(after)}`)
  })

  await testCase("P05. another agency's owner is refused on agency A's truck and nothing changes", async () => {
    const t = await seedTruck(agencyA, 1000)
    const before = await truck(t)
    const r = await callAs(ownerB, SET_SQL, [t, before.version, 9000])
    expect(r.raised === 'Vehicle not found or access denied.', `reply ${short(r)}`)
    const after = await truck(t)
    expect(after.payload_kg === 1000 && after.version === before.version, `changed: ${short(after)}`)
  })

  await testCase('P06. a missing, zero, negative or above-60,000 kg payload is refused and nothing changes', async () => {
    const t = await seedTruck(agencyA, 1000)
    const before = await truck(t)
    for (const bad of [null, 0, -5, 60000.01, 100000]) {
      const r = await callAs(ownerA, SET_SQL, [t, before.version, bad])
      expect(r.raised === 'Payload must be more than 0 kg and at most 60000 kg.', `payload ${bad}: ${short(r)}`)
    }
    const ok = await callAs(ownerA, SET_SQL, [t, before.version, 60000])
    expect(ok.ok === true, `60000 kg should be accepted: ${short(ok)}`)
  })

  await testCase('P07. a stale expected version is a version_conflict result with nothing written', async () => {
    const t = await seedTruck(agencyA, 1000)
    const before = await truck(t)
    const r = await callAs(ownerA, SET_SQL, [t, before.version + 7, 2000])
    expect(r.ok === false && r.error === 'version_conflict' && r.current_version === before.version, `reply ${short(r)}`)
    const after = await truck(t)
    expect(after.payload_kg === 1000 && after.version === before.version, `changed: ${short(after)}`)
  })

  await testCase('P08. agency_vehicle_create fills the payload from the catalog, keeps a given one, refuses out of range', async () => {
    const r1 = await callAs(ownerA, CREATE_SQL, ['DL01PLC0001', 'eicher_14ft', null])
    expect(r1.ok === true && r1.state === 'created', `create ${short(r1)}`)
    const catalog = Number((await su(`SELECT capacity FROM public.trucks WHERE code = 'eicher_14ft'`)).rows[0].capacity)
    expect(Number(r1.vehicle.payload_kg) === catalog && catalog > 0, `payload ${r1.vehicle.payload_kg} vs catalog ${catalog}`)

    const r2 = await callAs(ownerA, CREATE_SQL, ['DL01PLC0002', 'eicher_14ft', 3500])
    expect(r2.ok === true && Number(r2.vehicle.payload_kg) === 3500, `given payload ${short(r2)}`)

    for (const bad of [0, -1, 70000]) {
      const r = await callAs(ownerA, CREATE_SQL, [`DL01PLC9${String(bad).replace('-', 'M')}`, 'eicher_14ft', bad])
      expect(r.raised === 'Payload must be more than 0 kg and at most 60000 kg.', `payload ${bad}: ${short(r)}`)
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
