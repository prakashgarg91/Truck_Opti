#!/usr/bin/env node
/**
 * Platform admins see driver positions only through a time-boxed, reason-logged support grant (follow-up to
 * GitHub issue #53, migration 20261205040000_trip_consent_expiry_admin_access.sql) - PGlite battery.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the full supabase/migrations chain
 * up to and including 20261205040000 and drives the tables / RPCs the way PostgREST does per request:
 * `SET ROLE authenticated` with `request.jwt.claims` set to the caller's sub.
 *
 * Contract under test:
 *   - An admin (public.users.role = 'admin') without an unexpired grant reads NO driver_locations rows.
 *   - An admin with an unexpired grant reads only the position of that grant's job, and only while that
 *     trip's consent is active. Each read the policy admits is written to admin_location_reads.
 *   - admin_location_access_grant(job, reason) is the only grant path: admin only, reason required (1..500
 *     characters), job must exist. Grants are time-boxed (60 minutes maximum) and stored with the reason.
 *   - A forged user_metadata.role = 'admin' confers nothing (A3 of admin_rls_proof stays the authority proof).
 *   - Customer and driver reads still work for their own rows (regression).
 *
 * Evidence class: local DB only (PGlite, single session). Hosted PostgREST / GoTrue behaviour is not covered.
 *
 * Usage:  node scripts/admin_location_access.db.test.mjs   (from the repo root)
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
const LAST_MIGRATION = '20261205040000_trip_consent_expiry_admin_access.sql'

if (!existsSync(PGLITE_BASE)) {
  console.error('FAIL: PGlite not found at ' + PGLITE_BASE + ' - run `npm ci` in frontend/ first.')
  process.exit(1)
}

const { PGlite } = await import(pathToFileURL(join(PGLITE_BASE, 'dist', 'index.js')).href)
const { uuid_ossp } = await import(pathToFileURL(join(PGLITE_BASE, 'dist', 'contrib', 'uuid_ossp.js')).href)

const db = await PGlite.create({ extensions: { uuid_ossp } })
const rawExec = db.exec.bind(db)
const rawQuery = db.query.bind(db)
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
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` - ${detail}` : ''}`)
}
function expect(cond, message) {
  if (!cond) throw new Error(message)
}
function firstLine(error) {
  const raw = error && error.message ? error.message : String(error)
  return raw.split('\n')[0].split(' [SQL:')[0].trim()
}
async function testCase(name, fn) {
  try {
    await fn()
    record(name, true)
  } catch (error) {
    record(name, false, (error && error.message ? error.message : String(error)).split('\n')[0].slice(0, 240))
  }
}

// ---------------------------------------------------------------------------
// Migrations
// ---------------------------------------------------------------------------
async function applyMigrations() {
  await db.exec(BOOTSTRAP)
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
  expect(files.includes(LAST_MIGRATION), `${LAST_MIGRATION} is missing`)
  for (const file of files) {
    const sqlText = readFileSync(join(MIGRATIONS_DIR, file), 'utf8')
    try {
      await db.exec(sqlText)
    } catch (error) {
      throw new Error(`migration ${file} failed: ${firstLine(error)}`)
    }
    if (file === LAST_MIGRATION) break
  }
}

// ---------------------------------------------------------------------------
// Identity helpers (what PostgREST does per request)
// ---------------------------------------------------------------------------
let seq = 0
const uid = () => `00000000-0000-4000-a000-${String(++seq).padStart(12, '0')}`

/** extraClaims lets a test present a token the way GoTrue embeds user_metadata (client-writable). */
async function actAs(sub, extraClaims = {}) {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, [
    sub ? JSON.stringify({ sub, role: 'authenticated', ...extraClaims }) : '{}',
  ])
  await db.exec('SET ROLE authenticated')
}
async function actAsService() {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, ['{}'])
}
async function asActor(userId, fn, extraClaims = {}) {
  await actAs(userId, extraClaims)
  try {
    return await fn()
  } finally {
    await actAsService()
  }
}
/** Superuser (service-role equivalent) statement. */
async function su(sql, params = []) {
  await actAsService()
  return db.query(sql, params)
}
async function suOne(sql, params = []) {
  return (await su(sql, params)).rows[0]
}
/** Runs a write as an actor; resolves to { rows } or { error } and never throws. */
async function writeOutcome(who, sql, params) {
  return asActor(who, async () => {
    try {
      return { rows: (await db.query(sql, params)).rows }
    } catch (error) {
      return { error: firstLine(error) }
    }
  })
}
function expectRlsDenied(outcome, label) {
  expect(outcome.error !== undefined && /row-level security|violates|permission denied/i.test(outcome.error), `${label} was not refused: ${outcome.error ?? 'accepted'}`)
}
function expectNoWrite(outcome, label) {
  const affected = outcome.rows ? outcome.rows.length : 0
  expect(outcome.error !== undefined || affected === 0, `${label} was accepted (${affected} row(s) changed)`)
}
const asJson = (raw) => (typeof raw === 'string' ? JSON.parse(raw) : raw)

// ---------------------------------------------------------------------------
// Fixtures (superuser). Same shapes as driver_location_trip_consent.db.test.mjs.
// ---------------------------------------------------------------------------
async function createUser(tag, { role = null, metadata = {} } = {}) {
  const id = uid()
  const email = `${tag}-${seq}@example.com`
  await su(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, $3::jsonb)`, [id, email, JSON.stringify(metadata)])
  if (role) {
    await su(`INSERT INTO public.users (id, email, role) VALUES ($1, $2, $3)`, [id, email, role])
  } else {
    await su(`INSERT INTO public.users (id, email) VALUES ($1, $2)`, [id, email])
  }
  return id
}
async function createAgencyRow(userId, tag) {
  const id = uid()
  await su(
    `INSERT INTO public.transport_agencies (id, user_id, company_name, city, status, gstin, pan_number)
     VALUES ($1, $2, $3, 'Delhi', 'approved', $4, $5)`,
    [id, userId, `${tag} Transport Pvt Ltd`, `07ABCDE${1000 + seq}A1Z5`, `ABCDE${4000 + seq}Q`]
  )
  return id
}
async function createDriver(userId, tag) {
  const id = uid()
  await su(
    `INSERT INTO public.drivers (id, user_id, full_name, phone, vehicle_type, status, is_online, pan_number)
     VALUES ($1, $2, $3, $4, 'eicher_14ft', 'approved', true, 'ABCDE1234F')`,
    [id, userId, `${tag} Driver`, `9${String(seq).padStart(9, '0')}`]
  )
  return id
}
async function employ(agencyId, driverId) {
  await su(
    `INSERT INTO public.agency_driver_employment (id, agency_id, driver_id, status) VALUES ($1, $2, $3, 'active')`,
    [uid(), agencyId, driverId]
  )
}
async function createCustomer(userId) {
  await su(
    `INSERT INTO public.customers (id, name, phone, email, address, city, state, pincode, gst_number, pan_number, created_by)
     VALUES ($1, 'Admin Access Logistics Pvt Ltd', $2, $3, 'Access Street, Demo Park', 'Delhi', 'Delhi', '110001', $4, $5, $1)`,
    [userId, '98888' + String(seq).padStart(5, '0'), `access-${seq}@example.com`, `ABCDE${1000 + seq}F`, `FGHIJ${2000 + seq}K`]
  )
  return userId
}
/** Shipment (customer's agency consent), agency job and the driver's accepted offer. No consent row. */
async function seedTrip(agencyId, customerId, customerUserId, driverId, tag) {
  const shipmentId = uid()
  await su(
    `INSERT INTO public.shipments
       (id, shipment_id, customer_id, created_by, origin, destination, status, total_weight, estimated_cost,
        vehicle_type, pickup_date, goods_description, estimated_value)
     VALUES ($1, $2, $3, $4, 'Delhi', 'Jaipur', 'pending', 1200, 18500, 'eicher_14ft', '2026-10-12', 'Electronics', 75000)`,
    [shipmentId, `ACCESS-${tag}-${++seq}-${Date.now()}`, customerId, customerUserId]
  )
  await su(
    `INSERT INTO public.shipment_agency_consents (shipment_id, agency_id, granted_via, granted_by)
     VALUES ($1, $2, 'platform_dispatch', $3)`,
    [shipmentId, agencyId, customerUserId]
  )
  const agencyJobId = uid()
  await su(
    `INSERT INTO public.agency_jobs (id, agency_id, shipment_id, fare, status, driver_id)
     VALUES ($1, $2, $3, 15000, 'accepted', $4)`,
    [agencyJobId, agencyId, shipmentId, driverId]
  )
  const offerId = uid()
  await su(
    `INSERT INTO public.job_offers (id, shipment_id, driver_id, expires_at, status)
     VALUES ($1, $2, $3, NOW() + interval '1 hour', 'accepted')`,
    [offerId, shipmentId, driverId]
  )
  return { shipmentId, agencyJobId, offerId }
}
/** An open consent for the trip plus the driver's current position, both written as the superuser. */
async function consentAndPosition(driverId, offerId, lat) {
  await su(`INSERT INTO public.driver_trip_location_consents (job_id, driver_id) VALUES ($1, $2)`, [offerId, driverId])
  await su(
    `INSERT INTO public.driver_locations (driver_id, lat, lng, consent_job_id, updated_at)
     VALUES ($1, $2, 72.87, $3, now())
     ON CONFLICT (driver_id) DO UPDATE SET lat = EXCLUDED.lat, lng = EXCLUDED.lng, consent_job_id = EXCLUDED.consent_job_id, updated_at = now()`,
    [driverId, lat, offerId]
  )
}

let adminUser, forgedUser, customerUser, customerId
let agencyUser, agencyId
let driverUser1, driver1, driverUser2, driver2
let tripA, tripB

async function setupFixtures() {
  adminUser = await createUser('access-admin', { role: 'admin' })
  forgedUser = await createUser('access-forged', { metadata: { role: 'admin' } })
  agencyUser = await createUser('access-agency')
  agencyId = await createAgencyRow(agencyUser, 'Access')
  customerUser = await createUser('access-customer')
  customerId = await createCustomer(customerUser)
  driverUser1 = await createUser('access-driver-1')
  driver1 = await createDriver(driverUser1, 'Access 1')
  await employ(agencyId, driver1)
  driverUser2 = await createUser('access-driver-2')
  driver2 = await createDriver(driverUser2, 'Access 2')
  await employ(agencyId, driver2)

  tripA = await seedTrip(agencyId, customerId, customerUser, driver1, 'a')
  tripB = await seedTrip(agencyId, customerId, customerUser, driver2, 'b')
  await consentAndPosition(driver1, tripA.offerId, 19.01)
  await consentAndPosition(driver2, tripB.offerId, 19.02)
}

const POSITION_COUNT_SQL = `SELECT driver_id FROM public.driver_locations ORDER BY lat`
const readPositions = (who, extraClaims = {}) =>
  asActor(who, async () => (await db.query(POSITION_COUNT_SQL)).rows.map((r) => r.driver_id), extraClaims)
const GRANT_SQL = `SELECT public.admin_location_access_grant($1::uuid, $2::text) AS r`
const requestGrant = (who, jobId, reason, extraClaims = {}) =>
  asActor(who, async () => asJson((await db.query(GRANT_SQL, [jobId, reason])).rows[0].r), extraClaims)

let grantA = null

// ---------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------
async function main() {
  await applyMigrations()
  await setupFixtures()

  await testCase('A0. schema: grant and read-log tables, the grant RPC and the read check exist; RLS is on', async () => {
    for (const t of ['admin_location_access_grants', 'admin_location_reads', 'driver_trip_location_consent_audit']) {
      const r = await suOne(
        `SELECT relrowsecurity AS on FROM pg_class WHERE oid = $1::regclass`,
        [`public.${t}`]
      )
      expect(r.on === true, `RLS is not enabled on public.${t}`)
    }
    for (const f of ['admin_location_access_grant', 'admin_location_read_allowed']) {
      const r = await suOne(`SELECT count(*)::int AS n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = $1`, [f])
      expect(r.n >= 1, `function public.${f} is missing`)
    }
  })

  await testCase('A1. an admin with no grant reads no driver positions, even with active consent', async () => {
    const seen = await readPositions(adminUser)
    expect(seen.length === 0, `admin without a grant read ${seen.length} position(s)`)
  })

  await testCase('A2. a driver or customer cannot create a support grant (RPC refused, direct insert refused)', async () => {
    const viaRpc = await requestGrant(driverUser1, tripA.offerId, 'trying')
    expect(viaRpc.ok === false && viaRpc.error === 'forbidden', `driver RPC expected forbidden, got ${JSON.stringify(viaRpc)}`)
    const customerRpc = await requestGrant(customerUser, tripA.offerId, 'trying')
    expect(customerRpc.ok === false && customerRpc.error === 'forbidden', `customer RPC expected forbidden, got ${JSON.stringify(customerRpc)}`)
    const direct = await writeOutcome(
      driverUser1,
      `INSERT INTO public.admin_location_access_grants (admin_id, job_id, reason) VALUES ($1, $2, 'direct')`,
      [driverUser1, tripA.offerId]
    )
    expectRlsDenied(direct, 'direct insert into admin_location_access_grants')
    const rows = await suOne(`SELECT count(*)::int AS n FROM public.admin_location_access_grants`)
    expect(rows.n === 0, `a refused caller left ${rows.n} grant row(s)`)
  })

  await testCase('A3. a forged user_metadata admin cannot create a grant or read a position', async () => {
    const forgedClaims = { user_metadata: { role: 'admin' } }
    const rpc = await requestGrant(forgedUser, tripA.offerId, 'forged', forgedClaims)
    expect(rpc.ok === false && rpc.error === 'forbidden', `forged admin RPC expected forbidden, got ${JSON.stringify(rpc)}`)
    const seen = await readPositions(forgedUser, forgedClaims)
    expect(seen.length === 0, `forged user_metadata admin read ${seen.length} position(s)`)
  })

  await testCase('A4. the grant RPC refuses an empty or oversized reason and an unknown job', async () => {
    const empty = await requestGrant(adminUser, tripA.offerId, '   ')
    expect(empty.ok === false && empty.error === 'reason_required', `blank reason expected reason_required, got ${JSON.stringify(empty)}`)
    const long = await requestGrant(adminUser, tripA.offerId, 'x'.repeat(501))
    expect(long.ok === false && long.error === 'reason_required', `501-character reason expected reason_required, got ${JSON.stringify(long)}`)
    const missing = await requestGrant(adminUser, uid(), 'ticket 4411')
    expect(missing.ok === false && missing.error === 'not_found', `unknown job expected not_found, got ${JSON.stringify(missing)}`)
  })

  await testCase('A5. an admin grant for one job shows that job position only, and the grant stores the reason', async () => {
    grantA = await requestGrant(adminUser, tripA.offerId, 'Ticket 4411: driver unreachable at loading point')
    expect(grantA.ok === true && typeof grantA.grant_id === 'string', `grant refused: ${JSON.stringify(grantA)}`)
    const seen = await readPositions(adminUser)
    expect(seen.length === 1 && seen[0] === driver1, `admin with grant for job A saw ${JSON.stringify(seen)} (expected only driver 1)`)
    const row = await suOne(`SELECT reason, job_id, admin_id FROM public.admin_location_access_grants WHERE id = $1`, [grantA.grant_id])
    expect(row.reason === 'Ticket 4411: driver unreachable at loading point', 'grant reason was not stored as entered')
    expect(row.job_id === tripA.offerId && row.admin_id === adminUser, 'grant row has the wrong job or admin')
  })

  await testCase('A6. every position the admin is shown is written to the read log', async () => {
    const before = await suOne(`SELECT count(*)::int AS n FROM public.admin_location_reads WHERE admin_id = $1 AND job_id = $2`, [adminUser, tripA.offerId])
    await readPositions(adminUser)
    const after = await suOne(`SELECT count(*)::int AS n FROM public.admin_location_reads WHERE admin_id = $1 AND job_id = $2`, [adminUser, tripA.offerId])
    expect(after.n > before.n, `read log did not grow (before ${before.n}, after ${after.n})`)
    const otherJob = await suOne(`SELECT count(*)::int AS n FROM public.admin_location_reads WHERE admin_id = $1 AND job_id = $2`, [adminUser, tripB.offerId])
    expect(otherJob.n === 0, `read log has ${otherJob.n} row(s) for a job the admin was not granted`)
  })

  await testCase('A7. admin cannot edit or delete a grant to extend it (no UPDATE or DELETE right)', async () => {
    const upd = await writeOutcome(
      adminUser,
      `UPDATE public.admin_location_access_grants SET expires_at = now() + interval '50 minutes' WHERE id = $1 RETURNING id`,
      [grantA.grant_id]
    )
    expectNoWrite(upd, 'admin update of own grant')
    const del = await writeOutcome(adminUser, `DELETE FROM public.admin_location_reads RETURNING id`, [])
    expectNoWrite(del, 'admin delete of read log')
    const reads = await suOne(`SELECT count(*)::int AS n FROM public.admin_location_reads`)
    expect(reads.n > 0, 'read log was emptied')
  })

  await testCase('A8. a grant longer than 60 minutes is refused by the table itself', async () => {
    const out = await su(
      `INSERT INTO public.admin_location_access_grants (admin_id, job_id, reason, granted_at, expires_at)
       VALUES ($1, $2, 'too long', now(), now() + interval '2 hours')`,
      [adminUser, tripB.offerId]
    ).then(() => 'accepted').catch((e) => firstLine(e))
    expect(/admin_location_access_grants_window/.test(out), `2 hour grant not refused by the window check: ${out}`)
  })

  await testCase('A9. an expired grant shows nothing; the admin cannot see job B without a grant', async () => {
    await su(
      `UPDATE public.admin_location_access_grants SET granted_at = now() - interval '2 hours', expires_at = now() - interval '90 minutes' WHERE id = $1`,
      [grantA.grant_id]
    )
    const seen = await readPositions(adminUser)
    expect(seen.length === 0, `admin read ${seen.length} position(s) with an expired grant`)
  })

  await testCase('A10. a fresh grant for job B does not reveal job A (only the granted job is visible)', async () => {
    const grantB = await requestGrant(adminUser, tripB.offerId, 'Ticket 4412: check arrival at delivery point')
    expect(grantB.ok === true, `grant B refused: ${JSON.stringify(grantB)}`)
    const seen = await readPositions(adminUser)
    expect(seen.length === 1 && seen[0] === driver2, `admin with grant for job B saw ${JSON.stringify(seen)} (expected only driver 2)`)
  })

  await testCase('A11. the consent gate still applies to an admin with a grant', async () => {
    await writeOutcome(
      driverUser2,
      `UPDATE public.driver_trip_location_consents SET ended_at = now() WHERE job_id = $1 AND driver_id = $2 RETURNING job_id`,
      [tripB.offerId, driver2]
    )
    const seen = await readPositions(adminUser)
    expect(seen.length === 0, `admin read a position after the driver ended consent: ${JSON.stringify(seen)}`)
  })

  await testCase('A12. regression: the driver reads its own row and the customer reads a shared trip position', async () => {
    const own = await readPositions(driverUser1)
    expect(own.length === 1 && own[0] === driver1, `driver 1 cannot read its own row (saw ${JSON.stringify(own)})`)
    expect(!own.includes(driver2), 'driver 1 can read driver 2 position')
    const cust = await readPositions(customerUser)
    expect(cust.includes(driver1), `customer cannot read the shared position for trip A (saw ${JSON.stringify(cust)})`)
  })

  const failed = results.filter((r) => !r.pass)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  return failed.length === 0
}

let ok = false
try {
  ok = await main()
} catch (error) {
  console.error('FAIL: harness error:', firstLine(error))
  ok = false
}
process.exit(ok ? 0 : 1)
