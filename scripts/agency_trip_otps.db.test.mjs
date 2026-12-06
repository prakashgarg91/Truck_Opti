#!/usr/bin/env node
/**
 * OPS-2: an agency's own-load trips (no customer login) cannot be started or finished, because the driver
 * must enter pickup and delivery OTPs that only the customer tracking page shows. PGlite battery on a REAL
 * PostgreSQL engine.
 *
 * It replays every migration, then calls agency_job_trip_otps the way PostgREST does (`SET ROLE
 * authenticated` with the caller's sub in request.jwt.claims) and checks:
 *   - it is SECURITY DEFINER with a pinned search_path, authenticated only (never anon);
 *   - the agency owner and an active dispatcher get the live driver offer's pickup and delivery OTPs;
 *   - another agency's owner, the trip's own driver, and a viewer / finance / fleet-manager member are
 *     refused (the driver even with a dispatcher membership), and no refusal carries a code;
 *   - a job with no live driver offer answers ok with no codes;
 *   - a customer-booked job is refused with customer_holds_codes (the customer gives those codes).
 *
 * Usage:  node scripts/agency_trip_otps.db.test.mjs   (from the repo root)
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
const MIGRATION_FILE = '20261210051000_agency_trip_otps.sql'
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
  return { userId, driverId }
}


/** Agency job on a fresh shipment; ownLoad = no customer (created_by NULL, agency_own_load consent). */
async function seedJob(agencyId, { ownLoad = true, driverId = null, customerUserId = null } = {}) {
  const shipmentId = uid()
  await su(
    `INSERT INTO public.shipments (id, shipment_id, created_by, origin, destination, status, total_weight, vehicle_type, pickup_date)
     VALUES ($1, $2, $3, 'Okhla Warehouse', 'Pune Depot', 'pending', 1200, 'eicher_14ft', '2026-12-12')`,
    [shipmentId, `OTP-${seq}-${Date.now()}`, ownLoad ? null : customerUserId]
  )
  await su(
    `INSERT INTO public.shipment_agency_consents (shipment_id, agency_id, granted_via, granted_by)
     VALUES ($1, $2, $3, $4)`,
    [shipmentId, agencyId, ownLoad ? 'agency_own_load' : 'platform_dispatch', ownLoad ? ownerA : customerUserId]
  )
  const jobId = uid()
  await su(
    `INSERT INTO public.agency_jobs (id, agency_id, shipment_id, status, driver_id, assigned_at)
     VALUES ($1, $2, $3, 'accepted', $4, CASE WHEN $4::uuid IS NULL THEN NULL ELSE now() END)`,
    [jobId, agencyId, shipmentId, driverId]
  )
  return { jobId, shipmentId }
}

/** The driver's agency offer for the job (superuser, as agency_job_assign_driver writes it). */
async function seedOffer(jobId, shipmentId, driverId, status = 'accepted') {
  const id = uid()
  await su(
    `INSERT INTO public.job_offers (id, shipment_id, driver_id, offered_at, expires_at, status, agency_job_id)
     VALUES ($1, $2, $3, now(), now() + interval '24 hours', $4, $5)`,
    [id, shipmentId, driverId, status, jobId]
  )
  return (await su(`SELECT id, pickup_otp, delivery_otp FROM public.job_offers WHERE id = $1`, [id])).rows[0]
}

const OTP_SQL = `SELECT public.agency_job_trip_otps($1::uuid) AS r`
const hasCode = (r, offer) => {
  const text = JSON.stringify(r)
  return text.includes(`"${offer.pickup_otp}"`) || text.includes(`"${offer.delivery_otp}"`)
}

let ownerA, ownerB, agencyA, agencyB, dispatcherA, fleetA, viewerA, financeA, driverA, customerUser

async function main() {
  await db.exec(BOOTSTRAP)
  const applied = await applyMigrations()
  console.log(`migrations applied: ${applied.length} (last=${applied[applied.length - 1]})`)
  console.log(`migration ${MIGRATION_FILE}: ${MIGRATION_PRESENT ? 'present' : 'MISSING'}`)

  ownerA = await createUser('otp-owner-a')
  agencyA = await createAgency(ownerA, 'Otp A')
  ownerB = await createUser('otp-owner-b')
  agencyB = await createAgency(ownerB, 'Otp B')
  dispatcherA = await seedStaff(agencyA, 'otp-dispatcher', 'dispatcher')
  fleetA = await seedStaff(agencyA, 'otp-fleet', 'fleet_manager')
  viewerA = await seedStaff(agencyA, 'otp-viewer', 'viewer')
  financeA = await seedStaff(agencyA, 'otp-finance', 'finance')
  driverA = await seedDriverUser(agencyA, 'otp-driver')
  customerUser = await createUser('otp-customer')

  await testCase('T01. agency_job_trip_otps is SECURITY DEFINER, search_path pinned, authenticated only', async () => {
    const f = (
      await su(`SELECT p.prosecdef, array_to_string(p.proconfig, ',') AS cfg,
                       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_x,
                       has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_x
                  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                 WHERE n.nspname = 'public' AND p.proname = 'agency_job_trip_otps'`)
    ).rows
    expect(f.length === 1, `expected one function, found ${f.length}`)
    expect(f[0].prosecdef === true, 'not SECURITY DEFINER')
    expect(/search_path=public/.test(f[0].cfg || ''), `search_path not pinned: ${f[0].cfg}`)
    expect(f[0].auth_x === true && f[0].anon_x === false, `grants ${short(f[0])}`)
  })

  await testCase("T02. the owner gets the live offer's pickup and delivery OTPs of an own-load job", async () => {
    const { jobId, shipmentId } = await seedJob(agencyA, { driverId: driverA.driverId })
    const offer = await seedOffer(jobId, shipmentId, driverA.driverId)
    expect(/^[0-9]{4}$/.test(offer.pickup_otp) && /^[0-9]{4}$/.test(offer.delivery_otp), `fixture ${short(offer)}`)
    const r = await callAs(ownerA, OTP_SQL, [jobId])
    expect(r.ok === true && r.state === 'ready', `reply ${short(r)}`)
    expect(r.pickup_otp === offer.pickup_otp && r.delivery_otp === offer.delivery_otp, `codes ${short(r)}`)
    expect(r.offer_id === offer.id && r.offer_status === 'accepted' && r.pickup_verified === false, `offer ${short(r)}`)
  })

  await testCase('T03. an active dispatcher of the same agency gets the same codes', async () => {
    const { jobId, shipmentId } = await seedJob(agencyA, { driverId: driverA.driverId })
    const offer = await seedOffer(jobId, shipmentId, driverA.driverId, 'pending')
    const r = await callAs(dispatcherA, OTP_SQL, [jobId])
    expect(r.ok === true && r.pickup_otp === offer.pickup_otp && r.delivery_otp === offer.delivery_otp, `reply ${short(r)}`)
    expect(r.offer_status === 'pending', `status ${short(r)}`)
  })

  await testCase("T04. another agency's owner is refused and the refusal carries no code", async () => {
    const { jobId, shipmentId } = await seedJob(agencyA, { driverId: driverA.driverId })
    const offer = await seedOffer(jobId, shipmentId, driverA.driverId)
    const r = await callAs(ownerB, OTP_SQL, [jobId])
    expect(r.raised === 'Job not found or access denied.', `reply ${short(r)}`)
    expect(!hasCode(r, offer), 'refusal leaked a code')
  })

  await testCase("T05. the trip's driver and viewer / finance / fleet-manager staff are refused with no code", async () => {
    const { jobId, shipmentId } = await seedJob(agencyA, { driverId: driverA.driverId })
    const offer = await seedOffer(jobId, shipmentId, driverA.driverId)
    for (const [label, who] of [['driver', driverA.userId], ['viewer', viewerA], ['finance', financeA], ['fleet manager', fleetA]]) {
      const r = await callAs(who, OTP_SQL, [jobId])
      expect(r.raised && r.ok === undefined, `${label} was not refused: ${short(r)}`)
      expect(!hasCode(r, offer), `${label} refusal leaked a code`)
    }
  })

  await testCase('T06. a job with no live driver offer answers ok with no codes', async () => {
    const { jobId } = await seedJob(agencyA)
    const r = await callAs(ownerA, OTP_SQL, [jobId])
    expect(r.ok === true && r.state === 'no_driver_offer', `reply ${short(r)}`)
    expect(r.pickup_otp == null && r.delivery_otp == null, `codes ${short(r)}`)

    const second = await seedJob(agencyA, { driverId: driverA.driverId })
    const declined = await seedOffer(second.jobId, second.shipmentId, driverA.driverId, 'declined')
    const r2 = await callAs(ownerA, OTP_SQL, [second.jobId])
    expect(r2.ok === true && r2.state === 'no_driver_offer' && !hasCode(r2, declined), `declined offer ${short(r2)}`)
  })

  await testCase('T07. a customer-booked job is refused with customer_holds_codes and no code', async () => {
    const { jobId, shipmentId } = await seedJob(agencyA, { ownLoad: false, driverId: driverA.driverId, customerUserId: customerUser })
    const offer = await seedOffer(jobId, shipmentId, driverA.driverId)
    const r = await callAs(ownerA, OTP_SQL, [jobId])
    expect(r.ok === false && r.error === 'customer_holds_codes', `reply ${short(r)}`)
    expect(!hasCode(r, offer), 'refusal leaked a code')
  })

  await testCase("T08. the trip's driver is refused even when they also hold a dispatcher membership", async () => {
    const { jobId, shipmentId } = await seedJob(agencyA, { driverId: driverA.driverId })
    const offer = await seedOffer(jobId, shipmentId, driverA.driverId)
    await su(
      `INSERT INTO public.agency_memberships (id, agency_id, user_id, scope, status) VALUES ($1, $2, $3, 'dispatcher', 'active')`,
      [uid(), agencyA, driverA.userId]
    )
    const r = await callAs(driverA.userId, OTP_SQL, [jobId])
    expect(r.raised === 'Trip codes are not shown to the driver of the trip.', `reply ${short(r)}`)
    expect(!hasCode(r, offer), 'refusal leaked a code')
  })

  const failed = results.filter((r) => !r.pass)
  console.log(`\n${results.length - failed.length}/${results.length} cases passed`)
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('FATAL', error)
  process.exit(1)
})
