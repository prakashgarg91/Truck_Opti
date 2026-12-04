#!/usr/bin/env node
/**
 * Agency driver licence masking, PGlite battery.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the whole
 * supabase/migrations chain including 20261205020000_agency_licence_masking.sql and calls the
 * functions the way PostgREST does: `SET ROLE authenticated` with `request.jwt.claims` set to the caller.
 *
 * Pinned contract (agency_driver_employment.licence_number):
 *   - Column: no SELECT for anon or authenticated. Direct reads of the column are refused (42501).
 *     Every other column keeps its authenticated SELECT. Writes are unchanged.
 *   - public.agency_licence_mask(text): last 4 characters, the rest 'X'. NULL and '' give NULL.
 *   - public.agency_driver_employment_list(): caller's agency for dispatcher, fleet_manager, finance,
 *     viewer (owner always) plus admins; returns licence_masked and NEVER licence_number.
 *   - public.agency_employment_licence_reveal(employment_id, reason): owner and finance scope of the
 *     employment's agency only. Reason 1..500 chars. Writes one agency_licence_reveals row BEFORE it
 *     returns the value. Missing record and foreign agency get the same refusal.
 *   - agency_licence_reveals: append-only (UPDATE, DELETE, TRUNCATE refused). Readable by the owner and
 *     finance of its agency. Not writable by clients.
 *   - Command RPCs (create replay, update, end) return licence_masked, never licence_number.
 *   - anon: no EXECUTE on the list, reveal or mask functions.
 *   - The driver's own full licence is still served by driver_own_sensitive_profile (drivers.license_number).
 *
 * Evidence class: local DB only (PGlite, single session).
 * Usage:  node scripts/agency_licence_masking.db.test.mjs   (from the repo root)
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

/** Resolves with { code, message } when the call is refused, or null when it was accepted. */
async function refusal(promise) {
  try {
    await promise
    return null
  } catch (error) {
    return { code: error && error.code ? String(error.code) : '', message: firstLine(error) }
  }
}

let seq = 0
const uid = () => `00000000-0000-4000-a000-${String(++seq).padStart(12, '0')}`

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
const LICENCE_A = 'DL-0420190001234'
const LICENCE_B = 'DLB-99887766'
const LICENCE_NEW = 'NEW-LICENCE-5678'
const OWN_DRIVER_LICENCE = 'DRV-OWN-LICENCE-5555'

function maskOf(value) {
  return value.length <= 4 ? 'X'.repeat(value.length) : 'X'.repeat(value.length - 4) + value.slice(-4)
}

async function createUser(tag) {
  const id = uid()
  const email = `${tag}-${seq}@example.com`
  await su(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, $3::jsonb)`, [id, email, '{}'])
  await su(`INSERT INTO public.users (id, email) VALUES ($1, $2)`, [id, email])
  return id
}

async function createAgencyRow(userId, tag) {
  const id = uid()
  await su(
    `INSERT INTO public.transport_agencies (id, user_id, company_name, city, status, gstin, pan_number, sac_code)
     VALUES ($1, $2, $3, 'Delhi', 'approved', $4, $5, '996512')`,
    [id, userId, `${tag} Transport Pvt Ltd`, `07ABCDE${1000 + seq}A1Z5`, `ABCDE${4000 + seq}Q`]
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

async function employ(id, agencyId, driverId, licence) {
  await su(
    `INSERT INTO public.agency_driver_employment (id, agency_id, driver_id, licence_number, licence_class, licence_expiry, contact_phone, status)
     VALUES ($1, $2, $3, $4, 'LMV-TR', '2030-01-01', '9810011223', 'active')`,
    [id, agencyId, driverId, licence]
  )
}

let ownerA, ownerB, fleetA, financeA, dispatcherA, viewerA, noAgency, driverUser
let agencyA, agencyB
let empA, empB, drvA, drvB, drvOwn

async function setupFixtures() {
  ownerA = await createUser('lic-owner-a')
  agencyA = await createAgencyRow(ownerA, 'LIC A')
  ownerB = await createUser('lic-owner-b')
  agencyB = await createAgencyRow(ownerB, 'LIC B')

  fleetA = await seedStaff(agencyA, 'lic-fleet', 'fleet_manager')
  financeA = await seedStaff(agencyA, 'lic-finance', 'finance')
  dispatcherA = await seedStaff(agencyA, 'lic-dispatcher', 'dispatcher')
  viewerA = await seedStaff(agencyA, 'lic-viewer', 'viewer')
  noAgency = await createUser('lic-no-agency')

  drvA = await createDriver('Asha Licence', '9000000101')
  drvB = await createDriver('Bharat Licence', '9000000102')
  drvOwn = await createDriver('Chirag Own', '9000000103')

  empA = uid()
  empB = uid()
  await employ(empA, agencyA, drvA, LICENCE_A)
  await employ(empB, agencyB, drvB, LICENCE_B)

  // The driver's own profile, with a full licence in drivers.license_number.
  driverUser = await createUser('lic-driver')
  await su(`UPDATE public.drivers SET user_id = $1, license_number = $2 WHERE id = $3`, [driverUser, OWN_DRIVER_LICENCE, drvOwn])
}

const LIST_SQL = `SELECT * FROM public.agency_driver_employment_list()`
const REVEAL_SQL = `SELECT public.agency_employment_licence_reveal($1::uuid, $2::text) AS value`

async function listAs(userId) {
  return asActor(userId, async () => (await db.query(LIST_SQL)).rows)
}

async function revealAs(userId, employmentId, reason) {
  return asActor(userId, async () => (await db.query(REVEAL_SQL, [employmentId, reason])).rows[0].value)
}

async function auditCount(employmentId) {
  return (await suOne(`SELECT count(*)::int AS n FROM public.agency_licence_reveals WHERE employment_id = $1`, [employmentId])).n
}

async function main() {
  await db.exec(BOOTSTRAP)
  const applied = await applyMigrations()
  console.log(`migrations applied: ${applied.length} (last=${applied[applied.length - 1]})`)
  await setupFixtures()

  await testCase('L01. licence_number has no SELECT for authenticated or anon; other columns keep SELECT', async () => {
    const authLicence = (await suOne(
      `SELECT has_column_privilege('authenticated', 'public.agency_driver_employment', 'licence_number', 'SELECT') AS ok`
    )).ok
    const anonTable = (await suOne(
      `SELECT has_table_privilege('anon', 'public.agency_driver_employment', 'SELECT') AS ok`
    )).ok
    const authStatus = (await suOne(
      `SELECT has_column_privilege('authenticated', 'public.agency_driver_employment', 'status', 'SELECT') AS ok`
    )).ok
    const authWrite = (await suOne(
      `SELECT has_table_privilege('authenticated', 'public.agency_driver_employment', 'UPDATE') AS ok`
    )).ok
    expect(authLicence === false, 'authenticated can still SELECT licence_number')
    expect(anonTable === false, 'anon still has a table-level SELECT')
    expect(authStatus === true, 'authenticated lost SELECT on status')
    expect(authWrite === true, 'authenticated lost UPDATE on the table')
  })

  await testCase('L02. a direct read of licence_number is refused for the owner and for fleet_manager', async () => {
    const owner = await refusal(asActor(ownerA, () => db.query(`SELECT licence_number FROM public.agency_driver_employment`)))
    const fleet = await refusal(asActor(fleetA, () => db.query(`SELECT * FROM public.agency_driver_employment`)))
    expect(owner && owner.code === '42501', `owner direct read not refused with 42501: ${JSON.stringify(owner)}`)
    expect(fleet && fleet.code === '42501', `fleet_manager select * not refused with 42501: ${JSON.stringify(fleet)}`)
  })

  await testCase('L03. a direct read of the non-sensitive columns still works for staff', async () => {
    const rows = await asActor(fleetA, async () =>
      (await db.query(`SELECT id, status, licence_class, licence_expiry, contact_phone FROM public.agency_driver_employment`)).rows
    )
    expect(rows.length >= 1, 'no rows for fleet_manager on the allowed columns')
  })

  await testCase('L04. anon cannot read the table, the list, the reveal or the mask', async () => {
    const t = await refusal(asAnon(`SELECT id FROM public.agency_driver_employment`))
    const l = await refusal(asAnon(LIST_SQL))
    const r = await refusal(asAnon(`SELECT public.agency_employment_licence_reveal('${empA}'::uuid, 'checking access')`))
    const m = await refusal(asAnon(`SELECT public.agency_licence_mask('DL-1234')`))
    expect(t !== null, 'anon read the table')
    expect(l !== null, 'anon executed the list')
    expect(r !== null, 'anon executed the reveal')
    expect(m !== null, 'anon executed the mask helper')
    const grants = await suOne(
      `SELECT has_function_privilege('anon', 'public.agency_employment_licence_reveal(uuid,text)', 'EXECUTE') AS r,
              has_function_privilege('anon', 'public.agency_driver_employment_list()', 'EXECUTE') AS l,
              has_function_privilege('authenticated', 'public.agency_employment_licence_reveal(uuid,text)', 'EXECUTE') AS ra`
    )
    expect(grants.r === false && grants.l === false, 'anon holds EXECUTE on a licence function')
    expect(grants.ra === true, 'authenticated cannot execute the reveal')
  })

  await testCase('L05. the mask helper keeps the last 4 characters and nothing else', async () => {
    const row = await suOne(
      `SELECT public.agency_licence_mask('DL-0420190001234') AS long,
              public.agency_licence_mask('ABCD') AS four,
              public.agency_licence_mask('AB') AS short,
              public.agency_licence_mask('') AS empty,
              public.agency_licence_mask(NULL) AS nul`
    )
    expect(row.long === 'XXXXXXXXXXXX1234', `long: ${row.long}`)
    expect(row.four === 'XXXX', `four: ${row.four}`)
    expect(row.short === 'XX', `short: ${row.short}`)
    expect(row.empty === null && row.nul === null, 'empty or NULL did not map to NULL')
  })

  await testCase('L06. the list returns licence_masked for staff and never a licence_number key', async () => {
    const rows = await listAs(fleetA)
    const row = rows.find((r) => r.driver_id === drvA)
    expect(row, 'agency A employment missing from the list')
    expect(row.licence_masked === maskOf(LICENCE_A), `masked value wrong: ${row.licence_masked}`)
    expect(!Object.prototype.hasOwnProperty.call(row, 'licence_number'), 'list row carries licence_number')
    expect(!JSON.stringify(rows).includes(LICENCE_A), 'full licence appears in the list payload')
    expect(!rows.some((r) => r.driver_id === drvB), 'agency B employment visible to agency A')
  })

  await testCase('L07. the list is scope-aware: owner, finance, dispatcher and viewer read; no agency sees nothing', async () => {
    for (const [who, label] of [[ownerA, 'owner'], [financeA, 'finance'], [dispatcherA, 'dispatcher'], [viewerA, 'viewer']]) {
      const rows = await listAs(who)
      expect(rows.some((r) => r.driver_id === drvA), `${label} cannot read the list`)
    }
    const none = await listAs(noAgency)
    expect(none.length === 0, 'a user with no agency read the list')
    const bRows = await listAs(ownerB)
    expect(bRows.some((r) => r.driver_id === drvB) && !bRows.some((r) => r.driver_id === drvA), 'owner B sees the wrong agency')
  })

  await testCase('L08. owner reveal returns the full value and writes one audit row first', async () => {
    const before = await auditCount(empA)
    const value = await revealAs(ownerA, empA, 'Checking the licence for a trip booking')
    expect(value === LICENCE_A, `owner got ${value}`)
    const after = await auditCount(empA)
    expect(after === before + 1, `audit rows ${before} -> ${after}`)
    const row = await suOne(
      `SELECT agency_id, revealed_by, reason FROM public.agency_licence_reveals WHERE employment_id = $1 ORDER BY revealed_at DESC LIMIT 1`,
      [empA]
    )
    expect(row.agency_id === agencyA && row.revealed_by === ownerA, 'audit row has the wrong agency or actor')
    expect(row.reason === 'Checking the licence for a trip booking', 'audit reason not stored')
  })

  await testCase('L09. finance scope reveal is allowed and logged', async () => {
    const before = await auditCount(empA)
    const value = await revealAs(financeA, empA, 'Payroll licence check')
    expect(value === LICENCE_A, 'finance did not get the full value')
    expect((await auditCount(empA)) === before + 1, 'finance reveal not logged')
  })

  await testCase('L10. fleet_manager, dispatcher and viewer are refused, and a refusal writes no audit row', async () => {
    const before = await auditCount(empA)
    for (const [who, label] of [[fleetA, 'fleet_manager'], [dispatcherA, 'dispatcher'], [viewerA, 'viewer']]) {
      const err = await refusal(asActor(who, () => db.query(REVEAL_SQL, [empA, 'trying to see it'])))
      expect(err && err.code === '42501', `${label} reveal not refused with 42501: ${JSON.stringify(err)}`)
    }
    expect((await auditCount(empA)) === before, 'a refused reveal wrote an audit row')
  })

  await testCase('L11. foreign owner, missing record and foreign agency get the same refusal', async () => {
    const foreign = await refusal(asActor(ownerB, () => db.query(REVEAL_SQL, [empA, 'probing an id'])))
    const missing = await refusal(asActor(ownerA, () => db.query(REVEAL_SQL, [uid(), 'probing an id'])))
    expect(foreign && missing, 'a refusal was expected for both')
    expect(foreign.code === '42501' && missing.code === '42501', 'refusal codes differ')
    expect(foreign.message === missing.message, `messages differ: "${foreign.message}" vs "${missing.message}"`)
  })

  await testCase('L12. the reason is required: empty and over 500 characters are refused', async () => {
    const empty = await refusal(asActor(ownerA, () => db.query(REVEAL_SQL, [empA, '   '])))
    const long = await refusal(asActor(ownerA, () => db.query(REVEAL_SQL, [empA, 'x'.repeat(501)])))
    expect(empty && empty.code === '22023', `empty reason not refused: ${JSON.stringify(empty)}`)
    expect(long && long.code === '22023', `long reason not refused: ${JSON.stringify(long)}`)
  })

  await testCase('L13. the audit table is append-only: UPDATE, DELETE and TRUNCATE are refused even for superuser', async () => {
    const upd = await refusal(su(`UPDATE public.agency_licence_reveals SET reason = 'changed'`))
    const del = await refusal(su(`DELETE FROM public.agency_licence_reveals`))
    const trn = await refusal(su(`TRUNCATE public.agency_licence_reveals`))
    expect(upd && /append-only/.test(upd.message), `UPDATE not blocked: ${JSON.stringify(upd)}`)
    expect(del && /append-only/.test(del.message), `DELETE not blocked: ${JSON.stringify(del)}`)
    expect(trn && /append-only/.test(trn.message), `TRUNCATE not blocked: ${JSON.stringify(trn)}`)
  })

  await testCase('L14. audit rows are readable by owner and finance only, and no client can insert them', async () => {
    const ownerRows = await asActor(ownerA, async () => (await db.query(`SELECT id FROM public.agency_licence_reveals`)).rows)
    expect(ownerRows.length >= 2, 'owner cannot read its agency audit rows')
    const fleetRows = await asActor(fleetA, async () => (await db.query(`SELECT id FROM public.agency_licence_reveals`)).rows)
    expect(fleetRows.length === 0, 'fleet_manager read audit rows')
    const ins = await refusal(asActor(ownerA, () =>
      db.query(`INSERT INTO public.agency_licence_reveals (agency_id, employment_id, revealed_by, reason) VALUES ($1, $2, $1, 'forged')`, [agencyA, empA])
    ))
    expect(ins && ins.code === '42501', `client insert not refused: ${JSON.stringify(ins)}`)
    const anonRead = await refusal(asAnon(`SELECT id FROM public.agency_licence_reveals`))
    expect(anonRead !== null, 'anon read the audit table')
  })

  await testCase('L15. create replay, update and end return licence_masked and never the full value', async () => {
    const replay = await asActor(fleetA, async () =>
      (await db.query(`SELECT public.agency_driver_employment_create($1::uuid, $2::text) AS r`, [drvA, 'IGNORED-LICENCE-0000'])).rows[0].r
    )
    expect(replay.ok === true && replay.state === 'idempotent_replay', `create replay state: ${replay.state}`)
    expect(replay.employment.licence_masked === maskOf(LICENCE_A), 'replay did not return the masked value')
    expect(!('licence_number' in replay.employment), 'replay carries licence_number')

    const updated = await asActor(fleetA, async () =>
      (await db.query(`SELECT public.agency_driver_employment_update($1::uuid, $2::int, $3::jsonb) AS r`, [
        empA, 1, JSON.stringify({ licence_number: LICENCE_NEW }),
      ])).rows[0].r
    )
    expect(updated.ok === true && updated.state === 'updated', `update state: ${JSON.stringify(updated).slice(0, 160)}`)
    expect(updated.employment.licence_masked === maskOf(LICENCE_NEW), `update masked value wrong: ${updated.employment.licence_masked}`)
    expect(!JSON.stringify(updated).includes(LICENCE_NEW), 'update response contains the full value')

    const stored = await revealAs(ownerA, empA, 'Confirming the updated licence')
    expect(stored === LICENCE_NEW, 'update did not store the new licence')
  })

  await testCase('L16. end returns the masked employment to the fleet manager', async () => {
    const drvEnd = await createDriver('Divya End', '9000000104')
    const empEnd = uid()
    await employ(empEnd, agencyA, drvEnd, 'END-LICENCE-4321')
    const ended = await asActor(fleetA, async () =>
      (await db.query(`SELECT public.agency_driver_employment_end($1::uuid, $2::int) AS r`, [empEnd, 1])).rows[0].r
    )
    expect(ended.ok === true && ended.state === 'ended', `end state: ${JSON.stringify(ended).slice(0, 160)}`)
    expect(ended.employment.licence_masked === maskOf('END-LICENCE-4321'), `end masked value wrong: ${ended.employment.licence_masked}`)
    expect(!JSON.stringify(ended).includes('END-LICENCE-4321'), 'end response contains the full value')
  })

  await testCase('L17. the driver still sees their own full licence through driver_own_sensitive_profile', async () => {
    const row = await asActor(driverUser, async () =>
      (await db.query(`SELECT license_number FROM public.driver_own_sensitive_profile()`)).rows[0]
    )
    expect(row && row.license_number === OWN_DRIVER_LICENCE, 'driver own licence not returned in full')
  })

  await testCase('L18. the reveal is not callable for an employment of an agency the caller only views', async () => {
    const err = await refusal(asActor(viewerA, () => db.query(REVEAL_SQL, [empB, 'cross agency'])))
    expect(err && err.code === '42501', 'viewer of agency A revealed agency B licence')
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
