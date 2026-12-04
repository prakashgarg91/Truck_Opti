#!/usr/bin/env node
/**
 * Driver location sharing is opt-in PER TRIP (GitHub issue #53) - PGlite battery.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the full
 * supabase/migrations chain (up to and including 20261204030000_driver_location_trip_consent.sql)
 * and drives the tables / RPCs the way PostgREST does per request: `SET ROLE authenticated` with
 * `request.jwt.claims` set to the caller's sub.
 *
 * Contract under test:
 *   public.driver_trip_location_consents(job_id -> job_offers, driver_id, granted_at, ended_at)
 *     - the assigned driver may INSERT an open consent only for their own offer in a sharing status,
 *       and may only END (set ended_at) their own consent; one active row per job.
 *     - agency staff of the job's agency read the consents; other agencies and anon read nothing.
 *   public.driver_trip_location_consent_active(job_id, driver_id) : true only while the open consent
 *     exists, the offer is still that driver's and its status is a sharing status.
 *   driver_locations.consent_job_id: a driver upsert is refused without an active consent for that job;
 *     the customer reads the position only while that consent is active.
 *   public.tracking_ping_record(...) : refused with 'location_consent_required' without an active consent.
 *
 * Evidence class: local DB only (PGlite, single session). Hosted PostgREST / GoTrue behaviour is not covered.
 *
 * Usage:  node scripts/driver_location_trip_consent.db.test.mjs   (from the repo root)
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
async function asActor(userId, fn) {
  await actAs(userId)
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
/** A refused write must be the RLS/policy refusal itself, not a harness or SQL error. */
function expectRlsDenied(outcome, label) {
  expect(outcome.error !== undefined && /row-level security|violates/i.test(outcome.error), `${label} was not refused by policy: ${outcome.error ?? "accepted"}`)
}
function expectNoWrite(outcome, label) {
  const affected = outcome.rows ? outcome.rows.length : 0
  expect(outcome.error !== undefined || affected === 0, `${label} was accepted (${affected} row(s) changed)`)
}
async function requireTable(name) {
  const r = await suOne(
    `SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
      WHERE ns.nspname = 'public' AND c.relname = $1 AND c.relkind = 'r'`,
    [name]
  )
  expect(r.n === 1, `table public.${name} does not exist`)
}
async function requireFunction(name) {
  const r = await suOne(
    `SELECT count(*)::int AS n FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
      WHERE ns.nspname = 'public' AND p.proname = $1`,
    [name]
  )
  expect(r.n >= 1, `function public.${name} does not exist`)
}

// ---------------------------------------------------------------------------
// Fixtures (superuser). Mirrors scripts/agency_tracking.db.test.mjs.
// ---------------------------------------------------------------------------
async function createUser(tag) {
  const id = uid()
  const email = `${tag}-${seq}@example.com`
  await su(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, $3::jsonb)`, [id, email, '{}'])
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
async function seedStaff(agencyId, tag, scope) {
  const userId = await createUser(tag)
  await su(
    `INSERT INTO public.agency_memberships (id, agency_id, user_id, scope, status, revoked_at)
     VALUES ($1, $2, $3, $4, 'active', NULL)`,
    [uid(), agencyId, userId, scope]
  )
  return userId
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
  // The stakeholder policy compares shipments.customer_id with auth.uid(), so the customer row id is the user id.
  await su(
    `INSERT INTO public.customers (id, name, phone, email, address, city, state, pincode, gst_number, pan_number, created_by)
     VALUES ($1, 'Consent Logistics Pvt Ltd', $2, $3, 'Consent Street, Demo Park', 'Delhi', 'Delhi', '110001', $4, $5, $1)`,
    [userId, '99999' + String(seq).padStart(5, '0'), `consent-${seq}@example.com`, `ABCDE${1000 + seq}F`, `FGHIJ${2000 + seq}K`]
  )
  return userId
}

/**
 * Shipment (pre-dispatch, with the customer's agency consent), an agency job and the driver's offer.
 * The offer starts in `offerStatus`. No consent row is created here.
 */
async function seedTrip(agencyId, customerId, customerUserId, driverId, tag, offerStatus = 'accepted') {
  const shipmentId = uid()
  await su(
    `INSERT INTO public.shipments
       (id, shipment_id, customer_id, created_by, origin, destination, status, total_weight, estimated_cost,
        vehicle_type, pickup_date, goods_description, estimated_value)
     VALUES ($1, $2, $3, $4, 'Delhi', 'Jaipur', 'pending', 1200, 18500, 'eicher_14ft', '2026-10-12', 'Electronics', 75000)`,
    [shipmentId, `CONSENT-${tag}-${++seq}-${Date.now()}`, customerId, customerUserId]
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
     VALUES ($1, $2, $3, NOW() + interval '1 hour', $4)`,
    [offerId, shipmentId, driverId, offerStatus]
  )
  return { shipmentId, agencyJobId, offerId }
}

let ownerA, agencyA, ownerB, agencyB
let dispatcherA, dispatcherB, customerUser, customerId
let driverUser1, driver1, driverUser2, driver2
let trip1, trip2, trip3, tripDeclined

const PING_SQL = `SELECT public.tracking_ping_record($1::uuid, $2::numeric, $3::numeric, $4::numeric, $5::timestamptz) AS r`
let pingTick = 0
/** A recorded_at inside the 24h window and never in the future, spaced apart for each call. */
const pingTime = () => new Date(Date.now() - 2 * 60 * 60e3 - ++pingTick * 5 * 60e3).toISOString()

async function pingAs(who, agencyJobId) {
  return asActor(who, async () => {
    const r = await db.query(PING_SQL, [agencyJobId, 19.07, 72.87, 42, pingTime()])
    const raw = r.rows[0].r
    return typeof raw === 'string' ? JSON.parse(raw) : raw
  })
}

async function setupFixtures() {
  ownerA = await createUser('consent-owner-a')
  agencyA = await createAgencyRow(ownerA, 'Consent A', 'approved')
  ownerB = await createUser('consent-owner-b')
  agencyB = await createAgencyRow(ownerB, 'Consent B', 'approved')
  dispatcherA = await seedStaff(agencyA, 'consent-dispatcher-a', 'dispatcher')
  dispatcherB = await seedStaff(agencyB, 'consent-dispatcher-b', 'dispatcher')
  customerUser = await createUser('consent-customer')
  customerId = await createCustomer(customerUser)
  driverUser1 = await createUser('consent-driver-1')
  driver1 = await createDriver(driverUser1, 'Consent 1')
  await employ(agencyA, driver1)
  driverUser2 = await createUser('consent-driver-2')
  driver2 = await createDriver(driverUser2, 'Consent 2')
  await employ(agencyA, driver2)

  trip1 = await seedTrip(agencyA, customerId, customerUser, driver1, 't1')
  trip2 = await seedTrip(agencyA, customerId, customerUser, driver1, 't2')
  trip3 = await seedTrip(agencyA, customerId, customerUser, driver1, 't3')
  tripDeclined = await seedTrip(agencyA, customerId, customerUser, driver1, 'tdec', 'declined')
}

// ---------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------
async function main() {
  await applyMigrations()
  await setupFixtures()

  await testCase('C0. schema: consent table, gate helper and driver_locations.consent_job_id exist', async () => {
    await requireTable('driver_trip_location_consents')
    await requireFunction('driver_trip_location_consent_active')
    const col = await suOne(
      `SELECT count(*)::int AS n FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'driver_locations' AND column_name = 'consent_job_id'`
    )
    expect(col.n === 1, 'driver_locations.consent_job_id is missing')
    const rls = await suOne(
      `SELECT relrowsecurity AS on FROM pg_class WHERE oid = 'public.driver_trip_location_consents'::regclass`
    )
    expect(rls.on === true, 'RLS is not enabled on driver_trip_location_consents')
  })

  await testCase('C1. no consent yet: gate is false and the agency ping is refused location_consent_required', async () => {
    const active = await suOne(`SELECT public.driver_trip_location_consent_active($1::uuid, $2::uuid) AS a`, [trip1.offerId, driver1])
    expect(active.a === false, 'gate true without any consent row')
    const r = await pingAs(driverUser1, trip1.agencyJobId)
    expect(r.ok === false && r.error === 'location_consent_required', `expected location_consent_required, got ${JSON.stringify(r)}`)
  })

  await testCase('C2. a driver cannot grant consent for an offer that is not theirs', async () => {
    const out = await writeOutcome(
      driverUser2,
      `INSERT INTO public.driver_trip_location_consents (job_id, driver_id) VALUES ($1, $2) RETURNING id`,
      [trip1.offerId, driver2]
    )
    expectNoWrite(out, 'driver 2 consent for driver 1 offer')
  })

  await testCase('C3. a driver cannot grant consent for a declined offer', async () => {
    const out = await writeOutcome(
      driverUser1,
      `INSERT INTO public.driver_trip_location_consents (job_id, driver_id) VALUES ($1, $2) RETURNING id`,
      [tripDeclined.offerId, driver1]
    )
    expectNoWrite(out, 'consent for a declined offer')
  })

  await testCase('C4. the assigned driver grants consent for their own accepted trip', async () => {
    const out = await writeOutcome(
      driverUser1,
      `INSERT INTO public.driver_trip_location_consents (job_id, driver_id) VALUES ($1, $2) RETURNING id`,
      [trip1.offerId, driver1]
    )
    expect(!out.error && out.rows.length === 1, `own consent refused: ${out.error || 'no row'}`)
    const active = await suOne(`SELECT public.driver_trip_location_consent_active($1::uuid, $2::uuid) AS a`, [trip1.offerId, driver1])
    expect(active.a === true, 'gate is false right after the driver granted consent')
  })

  await testCase('C5. only one active consent per job (second open row refused)', async () => {
    const out = await writeOutcome(
      driverUser1,
      `INSERT INTO public.driver_trip_location_consents (job_id, driver_id) VALUES ($1, $2) RETURNING id`,
      [trip1.offerId, driver1]
    )
    expectNoWrite(out, 'second active consent for the same job')
  })

  await testCase('C6. with consent the agency ping is accepted', async () => {
    const r = await pingAs(driverUser1, trip1.agencyJobId)
    expect(r.ok === true && r.replay === false, `expected ok, got ${JSON.stringify(r)}`)
  })

  await testCase('C7. the driver cannot reopen an ended consent or end another driver consent', async () => {
    await writeOutcome(driverUser1, `UPDATE public.driver_trip_location_consents SET ended_at = now() WHERE job_id = $1 AND driver_id = $2`, [trip1.offerId, driver1])
    const reopen = await writeOutcome(
      driverUser1,
      `UPDATE public.driver_trip_location_consents SET ended_at = NULL WHERE job_id = $1 AND driver_id = $2 RETURNING job_id`,
      [trip1.offerId, driver1]
    )
    expectNoWrite(reopen, 'reopening an ended consent')
    const otherDriverEnd = await writeOutcome(
      driverUser2,
      `UPDATE public.driver_trip_location_consents SET ended_at = now() WHERE job_id = $1 RETURNING job_id`,
      [trip1.offerId]
    )
    expectNoWrite(otherDriverEnd, 'another driver ending the consent')
  })

  await testCase('C8. after the driver ends consent the gate is false and pings are refused again', async () => {
    const active = await suOne(`SELECT public.driver_trip_location_consent_active($1::uuid, $2::uuid) AS a`, [trip1.offerId, driver1])
    expect(active.a === false, 'gate still true after the consent ended')
    const r = await pingAs(driverUser1, trip1.agencyJobId)
    expect(r.ok === false && r.error === 'location_consent_required', `expected location_consent_required, got ${JSON.stringify(r)}`)
  })

  await testCase('C9. a new grant after a stop is a new row and works again (history kept)', async () => {
    const out = await writeOutcome(
      driverUser1,
      `INSERT INTO public.driver_trip_location_consents (job_id, driver_id) VALUES ($1, $2) RETURNING id`,
      [trip1.offerId, driver1]
    )
    expect(!out.error && out.rows.length === 1, `re-grant refused: ${out.error || 'no row'}`)
    const total = await suOne(`SELECT count(*)::int AS n FROM public.driver_trip_location_consents WHERE job_id = $1`, [trip1.offerId])
    expect(total.n === 2, `expected 2 history rows, got ${total.n}`)
  })

  await testCase('C10. agency staff read consents for their agency jobs only; other agency and anon read none', async () => {
    const own = await asActor(dispatcherA, async () => (await db.query(`SELECT count(*)::int AS n FROM public.driver_trip_location_consents WHERE job_id = $1`, [trip1.offerId])).rows[0].n)
    expect(own >= 1, `agency A dispatcher sees ${own} consent rows, expected >= 1`)
    const other = await asActor(dispatcherB, async () => (await db.query(`SELECT count(*)::int AS n FROM public.driver_trip_location_consents`)).rows[0].n)
    expect(other === 0, `agency B dispatcher sees ${other} consent rows`)
    await actAsService()
    await db.exec('RESET ROLE')
    await db.query(`SELECT set_config('request.jwt.claims', '{}', false)`)
    await db.exec('SET ROLE anon')
    let anonCount = 0
    try {
      anonCount = (await db.query(`SELECT count(*)::int AS n FROM public.driver_trip_location_consents`)).rows[0].n
    } catch {
      anonCount = 0
    }
    await actAsService()
    expect(anonCount === 0, `anon sees ${anonCount} consent rows`)
  })

  // driver_locations: the consent gate on writes and on the customer read.
  const upsertLocationSql =
    `INSERT INTO public.driver_locations (driver_id, lat, lng, consent_job_id, updated_at)
     VALUES ($1, $2, 72.87, $3, now())
     ON CONFLICT (driver_id) DO UPDATE SET lat = EXCLUDED.lat, lng = EXCLUDED.lng,
       consent_job_id = EXCLUDED.consent_job_id, updated_at = now()
     RETURNING driver_id`

  await testCase('C11. driver position write without consent_job_id is refused', async () => {
    const out = await writeOutcome(driverUser1, upsertLocationSql, [driver1, 19.0, null])
    expectRlsDenied(out, 'driver_locations upsert with no consent_job_id')
  })

  await testCase('C12. driver position write for a job without an active consent is refused', async () => {
    const out = await writeOutcome(driverUser1, upsertLocationSql, [driver1, 19.0, trip2.offerId])
    expectRlsDenied(out, 'driver_locations upsert for trip2 without consent')
  })

  await testCase('C13. driver position write with an active consent for that job is accepted', async () => {
    await writeOutcome(
      driverUser1,
      `INSERT INTO public.driver_trip_location_consents (job_id, driver_id) VALUES ($1, $2) RETURNING id`,
      [trip2.offerId, driver1]
    )
    const out = await writeOutcome(driverUser1, upsertLocationSql, [driver1, 19.1, trip2.offerId])
    expect(!out.error && out.rows.length === 1, `consented position refused: ${out.error || 'no row'}`)
  })

  await testCase('C14. customer reads the position only while that trip consent is active', async () => {
    const seen = () => asActor(customerUser, async () => (await db.query(`SELECT count(*)::int AS n FROM public.driver_locations WHERE driver_id = $1`, [driver1])).rows[0].n)
    expect((await seen()) === 1, 'customer cannot see the position while consent is active')
    await writeOutcome(driverUser1, `UPDATE public.driver_trip_location_consents SET ended_at = now() WHERE job_id = $1 AND driver_id = $2`, [trip2.offerId, driver1])
    expect((await seen()) === 0, 'customer still sees the position after consent ended')
  })

  await testCase('C15. consent stops by itself when the offer reaches a terminal status (no client call needed)', async () => {
    await writeOutcome(
      driverUser1,
      `INSERT INTO public.driver_trip_location_consents (job_id, driver_id) VALUES ($1, $2) RETURNING id`,
      [trip3.offerId, driver1]
    )
    const before = await suOne(`SELECT public.driver_trip_location_consent_active($1::uuid, $2::uuid) AS a`, [trip3.offerId, driver1])
    expect(before.a === true, 'gate not true before the trip ends')
    await su(`UPDATE public.job_offers SET status = 'delivered' WHERE id = $1`, [trip3.offerId])
    const after = await suOne(`SELECT public.driver_trip_location_consent_active($1::uuid, $2::uuid) AS a`, [trip3.offerId, driver1])
    expect(after.a === false, 'gate still true for a delivered offer')
    const out = await writeOutcome(driverUser1, upsertLocationSql, [driver1, 19.2, trip3.offerId])
    expectRlsDenied(out, 'position write for a delivered trip')
  })

  await testCase('C16. consent rows hold only ids and timestamps (no coordinates or personal fields)', async () => {
    const cols = await suOne(
      `SELECT string_agg(column_name, ',' ORDER BY column_name) AS c FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'driver_trip_location_consents'`
    )
    expect(cols.c === 'driver_id,ended_at,granted_at,id,job_id', `unexpected columns: ${cols.c}`)
  })

  // 24 hour expiry and the logged sweep (20261205040000). trip1 holds an open consent from C9.
  const sweep = (who) => asActor(who, async () => (await db.query(`SELECT expired_job_id, end_reason FROM public.driver_trip_location_consent_expire()`)).rows)
  const auditEvents = async (jobId) => (await su(`SELECT event FROM public.driver_trip_location_consent_audit WHERE job_id = $1 ORDER BY created_at, id`, [jobId])).rows.map((r) => r.event)

  await testCase('C17. a consent granted more than 24 hours ago no longer counts (gate, agency ping and position write refused)', async () => {
    await su(`UPDATE public.driver_trip_location_consents SET granted_at = now() - interval '25 hours' WHERE job_id = $1 AND ended_at IS NULL`, [trip1.offerId])
    const active = await suOne(`SELECT public.driver_trip_location_consent_active($1::uuid, $2::uuid) AS a`, [trip1.offerId, driver1])
    expect(active.a === false, 'gate still true for a consent older than 24 hours')
    const r = await pingAs(driverUser1, trip1.agencyJobId)
    expect(r.ok === false && r.error === 'location_consent_required', `expected location_consent_required, got ${JSON.stringify(r)}`)
    const out = await writeOutcome(driverUser1, upsertLocationSql, [driver1, 19.3, trip1.offerId])
    expectRlsDenied(out, 'position write under an expired consent')
  })

  await testCase('C18. the expiry sweep never closes another driver consent', async () => {
    const rows = await sweep(driverUser2)
    expect(!rows.some((x) => x.expired_job_id === trip1.offerId), 'driver 2 sweep closed driver 1 consent')
    const open = await suOne(`SELECT count(*)::int AS n FROM public.driver_trip_location_consents WHERE job_id = $1 AND ended_at IS NULL`, [trip1.offerId])
    expect(open.n === 1, `driver 1 open consent changed by another driver (open rows: ${open.n})`)
  })

  await testCase('C19. the driver sweep closes the expired consent and logs the expiry (grant, end and expiry all in the audit)', async () => {
    const rows = await sweep(driverUser1)
    const hit = rows.find((x) => x.expired_job_id === trip1.offerId)
    expect(hit && hit.end_reason === 'expired', `sweep did not report the expired consent: ${JSON.stringify(rows)}`)
    const open = await suOne(`SELECT count(*)::int AS n FROM public.driver_trip_location_consents WHERE job_id = $1 AND ended_at IS NULL`, [trip1.offerId])
    expect(open.n === 0, 'expired consent is still open after the sweep')
    const events = await auditEvents(trip1.offerId)
    expect(events.filter((e) => e === 'granted').length >= 2, `grant events missing: ${events.join(',')}`)
    expect(events.filter((e) => e === 'ended').length >= 1, `manual end event missing: ${events.join(',')}`)
    expect(events[events.length - 1] === 'expired', `last event is not expired: ${events.join(',')}`)
  })

  await testCase('C20. a fresh consent survives the sweep', async () => {
    const out = await writeOutcome(
      driverUser1,
      `INSERT INTO public.driver_trip_location_consents (job_id, driver_id) VALUES ($1, $2) RETURNING id`,
      [trip2.offerId, driver1]
    )
    expect(!out.error && out.rows.length === 1, `fresh consent refused: ${out.error || 'no row'}`)
    const rows = await sweep(driverUser1)
    expect(!rows.some((x) => x.expired_job_id === trip2.offerId), 'sweep closed a fresh consent')
    const active = await suOne(`SELECT public.driver_trip_location_consent_active($1::uuid, $2::uuid) AS a`, [trip2.offerId, driver1])
    expect(active.a === true, 'fresh consent is no longer active after the sweep')
  })

  await testCase('C21. a trip that closes ends its open consent at the next sweep, logged as closed', async () => {
    await su(`UPDATE public.job_offers SET status = 'delivered' WHERE id = $1`, [trip2.offerId])
    const gate = await suOne(`SELECT public.driver_trip_location_consent_active($1::uuid, $2::uuid) AS a`, [trip2.offerId, driver1])
    expect(gate.a === false, 'gate still true after the trip closed')
    const rows = await sweep(driverUser1)
    const hit = rows.find((x) => x.expired_job_id === trip2.offerId)
    expect(hit && hit.end_reason === 'closed', `sweep did not report the closed trip: ${JSON.stringify(rows)}`)
    const events = await auditEvents(trip2.offerId)
    expect(events[events.length - 1] === 'closed', `last event is not closed: ${events.join(',')}`)
  })

  await testCase('C22. consent rows still hold only ids and timestamps after the 24 hour change', async () => {
    const cols = await suOne(
      `SELECT string_agg(column_name, ',' ORDER BY column_name) AS c FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'driver_trip_location_consents'`
    )
    expect(cols.c === 'driver_id,ended_at,granted_at,id,job_id', `unexpected columns: ${cols.c}`)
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
