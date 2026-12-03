#!/usr/bin/env node
/**
 * #66: an approved load plan creates jobs. PGlite battery on a REAL PostgreSQL engine.
 *
 * It replays every migration, then drives agency_load_plan_save / approve / cancel the way PostgREST does
 * (`SET ROLE authenticated` with the caller's sub in request.jwt.claims) and checks what approval writes:
 *   - one consignment (public.shipments, status 'pending', LR number from the trigger) per truck load,
 *   - one 'agency_own_load' consent for the agency,
 *   - one 'pending' agency_jobs row carrying the load's truck and weight,
 *   - one agency_load_plan_jobs link row (read-only for staff, scoped per agency).
 * Cancelling an approved plan, or approving a newer version of the same name, cancels the plan's pending
 * jobs and consignments; it is refused with nothing written once a job has started.
 *
 * Usage:  node scripts/agency_load_plan_jobs.db.test.mjs   (from the repo root)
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
const MIGRATION_FILE = '20261203030000_load_plan_creates_jobs.sql'
const MIGRATION_PRESENT = existsSync(join(MIGRATIONS_DIR, MIGRATION_FILE))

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

function short(value) {
  return String(JSON.stringify(value)).slice(0, 220)
}

/**
 * Per-case resilience: a failing assertion records FAIL and the battery keeps running, so a
 * red-first run reports EVERY unmet contract clause with its exact reason.
 */
async function testCase(name, fn) {
  try {
    await fn()
    record(name, true)
  } catch (error) {
    const message = error && error.message ? error.message.split('\n')[0].slice(0, 240) : String(error)
    record(name, false, message)
  }
}

/** Every case that touches the load plan objects is gated on the migration file being present. */
async function gatedCase(name, fn) {
  await testCase(name, async () => {
    if (!MIGRATION_PRESENT) {
      throw new Error(`red: migration ${MIGRATION_FILE} is missing, so approval creates no jobs yet`)
    }
    await fn()
  })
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

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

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
const uid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`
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

/** Superuser statement (service-role equivalent). Always resets the role first. */
async function su(sql, params = []) {
  await actAsService()
  return db.query(sql, params)
}

async function suOne(sql, params = []) {
  return (await su(sql, params)).rows[0]
}

/** Superuser insert; resolves to the error text, or null when the row was accepted. */
async function insertError(sql, params = []) {
  try {
    await su(sql, params)
    return null
  } catch (error) {
    return firstLine(error)
  }
}

// ---------------------------------------------------------------------------
// Fixtures (superuser). Only tables from earlier migrations are touched in setup.
// ---------------------------------------------------------------------------
async function createUser(tag) {
  const id = uid()
  const email = `${tag}-${seq}@example.com`
  await su(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, $3::jsonb)`, [
    id,
    email,
    JSON.stringify({}),
  ])
  await su(`INSERT INTO public.users (id, email) VALUES ($1, $2)`, [id, email])
  return id
}

async function createAgencyRow(userId, tag, status = 'pending') {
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

async function seedAgreement(agencyId, clientName, status = 'active') {
  const id = uid()
  await su(
    `INSERT INTO public.agency_client_agreements (id, agency_id, client_name, status, idempotency_key)
     VALUES ($1, $2, $3, $4, $5)`,
    [id, agencyId, clientName, status, nx('lj-agr')]
  )
  return id
}

async function seedSite(agencyId, agreementId, siteKind, label, status = 'active') {
  const id = uid()
  await su(
    `INSERT INTO public.agency_client_sites
       (id, agency_id, agreement_id, site_kind, label, address_line, city, state, pincode, status, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, '1 Test Road', 'Pune', 'Maharashtra', '411001', $6, $7)`,
    [id, agencyId, agreementId, siteKind, label, status, nx('lj-site')]
  )
  return id
}


async function seedTruck(agencyId, payloadKg, rc) {
  const id = uid()
  await su(
    `INSERT INTO public.agency_trucks (id, agency_id, vehicle_type, rc_number, payload_kg)
     VALUES ($1, $2, 'eicher_14ft', $3, $4)`,
    [id, agencyId, rc ?? nx('DL01-LJ'), payloadKg]
  )
  return id
}

/** One draft order of agency A with one kg line per [quantity, weight]; pickup and drop are named sites. */
async function seedOrder(specs) {
  const orderId = uid()
  await su(
    `INSERT INTO public.agency_orders (id, agency_id, agreement_id, batch_id, client_order_ref, status, version)
     VALUES ($1, $2, $3, NULL, $4, 'draft', 1)`,
    [orderId, agencyA, agrA, nx('LJ-ORD')]
  )
  const lineIds = []
  let lineNo = 0
  for (const [quantity, weight] of specs) {
    lineNo += 1
    const id = uid()
    await su(
      `INSERT INTO public.agency_order_lines
         (id, agency_id, order_id, line_no, sku, description, quantity, unit, weight_per_unit_kg, length_m, width_m, height_m,
          pickup_site_id, drop_site_id, pickup_from, pickup_to, delivery_from, delivery_to)
       VALUES ($1, $2, $3, $4, 'SKU-LJ', 'Cement bags', $5, 'kg', $6, 1, 1, 1, $7, $8,
               '2026-12-10T04:30:00Z', '2026-12-10T08:30:00Z', '2026-12-11T04:30:00Z', '2026-12-11T12:30:00Z')`,
      [id, agencyA, orderId, lineNo, quantity, weight, sitePickup, siteDrop]
    )
    lineIds.push(id)
  }
  return { orderId, lineIds }
}

let ownerA, ownerB, agencyA, agencyB, agrA, sitePickup, siteDrop
let dispatcherA, viewerA

async function setupFixtures() {
  ownerA = await createUser('lj-owner-a')
  agencyA = await createAgencyRow(ownerA, 'LoadJobs A', 'approved')
  ownerB = await createUser('lj-owner-b')
  agencyB = await createAgencyRow(ownerB, 'LoadJobs B', 'approved')
  agrA = await seedAgreement(agencyA, 'Acme Cement')
  await seedSite(agencyA, agrA, 'bill_to', 'Head Office')
  sitePickup = await seedSite(agencyA, agrA, 'ship_to', 'Okhla Warehouse')
  siteDrop = await seedSite(agencyA, agrA, 'ship_to', 'Pune Depot')
  dispatcherA = await seedStaff(agencyA, 'lj-dispatcher', 'dispatcher')
  viewerA = await seedStaff(agencyA, 'lj-viewer', 'viewer')
}

const SAVE_SQL = `SELECT public.agency_load_plan_save($1::text, $2::uuid, $3::jsonb, $4::jsonb, $5::text) AS r`
const APPROVE_SQL = `SELECT public.agency_load_plan_approve($1::uuid, $2::int) AS r`
const CANCEL_SQL = `SELECT public.agency_load_plan_cancel($1::uuid, $2::int) AS r`

async function callAs(who, sql, params) {
  return asActor(who, async () => {
    try {
      const result = await db.query(sql, params)
      return parseJson(result.rows[0].r)
    } catch (error) {
      return { ok: false, raised: firstLine(error) }
    }
  })
}

/** Saves a draft plan as dispatcher A: loads = [[truckId, [[lineId, qty], ...]], ...]. */
async function savePlan(name, loads) {
  const payload = loads.map(([truckId, pairs]) => ({
    truck_id: truckId,
    lines: pairs.map(([orderLineId, quantity]) => ({ order_line_id: orderLineId, quantity })),
  }))
  const r = await callAs(dispatcherA, SAVE_SQL, [name, null, JSON.stringify(payload), '[]', nx('lj-key')])
  expect(r && r.ok === true, `save refused: ${short(r)}`)
  return r.plan_id
}

const approve = (who, planId, v) => callAs(who, APPROVE_SQL, [planId, v])
const cancel = (who, planId, v) => callAs(who, CANCEL_SQL, [planId, v])
const planRow = (id) => suOne(`SELECT status, version FROM public.agency_load_plans WHERE id = $1`, [id])

async function jobsOf(planId) {
  return (
    await su(
      `SELECT pj.load_id, l.truck_id AS load_truck, l.total_kg AS load_kg,
              j.id AS job_id, j.agency_id, j.truck_id, j.status AS job_status, j.weight_kg, j.notes, j.driver_id,
              s.id AS shipment_uuid, s.shipment_id AS shipment_ref, s.status AS shipment_status, s.origin, s.destination,
              s.total_weight, s.created_by, s.lr_number, s.vehicle_number, s.pickup_date,
              c.granted_via, c.revoked_at
         FROM public.agency_load_plan_jobs pj
         JOIN public.agency_load_plan_loads l ON l.id = pj.load_id
         JOIN public.agency_jobs j ON j.id = pj.agency_job_id
         JOIN public.shipments s ON s.id = pj.shipment_id
         LEFT JOIN public.shipment_agency_consents c ON c.shipment_id = s.id AND c.agency_id = j.agency_id
        WHERE pj.plan_id = $1
        ORDER BY pj.load_id`,
      [planId]
    )
  ).rows
}

const countAll = async () =>
  suOne(`SELECT (SELECT count(*) FROM public.agency_jobs)::int AS jobs,
                (SELECT count(*) FROM public.shipments)::int AS shipments,
                (SELECT count(*) FROM public.agency_load_plan_jobs)::int AS links`)

async function visible(who, sql, params = []) {
  return asActor(who, async () => (await db.query(sql, params)).rows.length)
}

async function main() {
  await db.exec(BOOTSTRAP)
  const applied = await applyMigrations()
  console.log(`migrations applied: ${applied.length} (last=${applied[applied.length - 1]})`)
  console.log(`migration ${MIGRATION_FILE}: ${MIGRATION_PRESENT ? 'present' : 'MISSING'}`)
  await setupFixtures()

  await gatedCase('J01. agency_load_plan_jobs has RLS on, staff may only read it, and the release helper is internal', async () => {
    const t = await suOne(`SELECT c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                            WHERE n.nspname = 'public' AND c.relname = 'agency_load_plan_jobs'`)
    expect(t && t.relrowsecurity === true, 'table missing or RLS off')
    const p = await suOne(`SELECT
        has_table_privilege('authenticated', 'public.agency_load_plan_jobs', 'SELECT') AS sel,
        has_table_privilege('authenticated', 'public.agency_load_plan_jobs', 'INSERT') AS ins,
        has_table_privilege('authenticated', 'public.agency_load_plan_jobs', 'UPDATE') AS upd,
        has_table_privilege('authenticated', 'public.agency_load_plan_jobs', 'DELETE') AS del,
        has_table_privilege('anon', 'public.agency_load_plan_jobs', 'SELECT') AS anon_sel,
        has_function_privilege('authenticated', 'public.agency_load_plan_release_jobs(uuid, text)', 'EXECUTE') AS helper`)
    expect(p.sel === true && p.ins === false && p.upd === false && p.del === false && p.anon_sel === false,
      `table grants ${short(p)}`)
    expect(p.helper === false, 'authenticated may execute the release helper')
  })

  let planA = null
  let truck1 = null
  let truck2 = null
  await gatedCase('J02. approving a plan creates one pending job and one consignment per truck load', async () => {
    truck1 = await seedTruck(agencyA, 1000, 'DL01AB1234')
    truck2 = await seedTruck(agencyA, 1000, 'DL01AB5678')
    const o = await seedOrder([[40, 10], [30, 10]])
    planA = await savePlan(nx('LJ-Monday'), [[truck1, [[o.lineIds[0], 40]]], [truck2, [[o.lineIds[1], 30]]]])
    const r = await approve(dispatcherA, planA, 1)
    expect(r.ok === true && r.state === 'approved' && r.version === 2, `approve ${short(r)}`)
    expect(r.jobs_created === 2 && Array.isArray(r.job_ids) && r.job_ids.length === 2, `reply ${short(r)}`)
    const rows = await jobsOf(planA)
    expect(rows.length === 2, `links ${rows.length}`)
    await gather(rows.map((j, i) => [`load ${i + 1}`, async () => {
      expect(r.job_ids.includes(j.job_id), 'job id not in reply')
      expect(j.agency_id === agencyA && j.job_status === 'pending' && j.driver_id === null, `job ${short(j)}`)
      expect(j.truck_id === j.load_truck, 'job truck is not the load truck')
      expect(Number(j.weight_kg) === Number(j.load_kg) && Number(j.load_kg) > 0, `weight ${j.weight_kg} vs ${j.load_kg}`)
      expect(j.shipment_status === 'pending' && Number(j.total_weight) === Number(j.load_kg), `shipment ${short(j)}`)
      expect(j.origin === 'Okhla Warehouse' && j.destination === 'Pune Depot', `route ${j.origin} -> ${j.destination}`)
      expect(j.created_by === null, 'consignment must have no personal owner (agency-scoped only)')
      expect(typeof j.lr_number === 'string' && j.lr_number.length > 0, 'no LR number')
      expect(/^LP-[0-9A-F]{12}$/.test(j.shipment_ref), `shipment ref ${j.shipment_ref}`)
      expect(['DL01AB1234', 'DL01AB5678'].includes(j.vehicle_number), `vehicle ${j.vehicle_number}`)
      expect(String(j.pickup_date).startsWith('2026-12-10') || new Date(j.pickup_date).getDate() === 10, `pickup ${j.pickup_date}`)
      expect(j.granted_via === 'agency_own_load' && j.revoked_at === null, `consent ${short(j)}`)
      expect(typeof j.notes === 'string' && j.notes.includes('load plan'), `notes ${j.notes}`)
    }]))
  })

  await gatedCase('J03. the jobs and links are visible to agency A staff and invisible to agency B', async () => {
    expect(planA, 'J02 did not run')
    const jobsSql = `SELECT j.id FROM public.agency_jobs j JOIN public.agency_load_plan_jobs pj ON pj.agency_job_id = j.id WHERE pj.plan_id = $1`
    const linkSql = `SELECT 1 FROM public.agency_load_plan_jobs WHERE plan_id = $1`
    await gather([
      ['dispatcher A sees 2 jobs', async () => expect((await visible(dispatcherA, jobsSql, [planA])) === 2, 'not 2')],
      ['viewer A sees 2 links', async () => expect((await visible(viewerA, linkSql, [planA])) === 2, 'not 2')],
      ['owner B sees no link', async () => expect((await visible(ownerB, linkSql, [planA])) === 0, 'leak')],
      ['owner B sees no job', async () => expect((await visible(ownerB, `SELECT 1 FROM public.agency_jobs WHERE agency_id = $1`, [agencyA])) === 0, 'leak')],
    ])
  })

  await gatedCase('J04. a refused approval creates nothing (version conflict and viewer scope)', async () => {
    const t = await seedTruck(agencyA, 1000)
    const o = await seedOrder([[10, 10]])
    const p = await savePlan(nx('LJ-refused'), [[t, [[o.lineIds[0], 10]]]])
    const before = await countAll()
    const r1 = await approve(dispatcherA, p, 7)
    const r2 = await approve(viewerA, p, 1)
    const after = await countAll()
    expect(r1.ok === false && r1.error === 'version_conflict', `stale version ${short(r1)}`)
    expect(r2.ok === false && r2.error === 'forbidden_scope', `viewer ${short(r2)}`)
    expect(JSON.stringify(before) === JSON.stringify(after), `rows written: ${short(before)} -> ${short(after)}`)
    expect((await planRow(p)).status === 'draft', 'plan left draft')
  })

  await gatedCase('J05. cancelling an approved plan cancels its pending jobs and consignments and revokes the consent', async () => {
    const t = await seedTruck(agencyA, 1000)
    const o = await seedOrder([[10, 10]])
    const p = await savePlan(nx('LJ-cancel'), [[t, [[o.lineIds[0], 10]]]])
    expect((await approve(dispatcherA, p, 1)).ok === true, 'approve')
    const c = await cancel(dispatcherA, p, 2)
    expect(c.ok === true && c.state === 'cancelled', `cancel ${short(c)}`)
    const rows = await jobsOf(p)
    expect(rows.length === 1, 'link missing')
    const j = rows[0]
    expect(j.job_status === 'cancelled' && j.shipment_status === 'cancelled' && j.revoked_at !== null, `after cancel ${short(j)}`)
  })

  await gatedCase('J06. cancel is refused with jobs_started once a job has moved, and nothing changes', async () => {
    const t1 = await seedTruck(agencyA, 1000)
    const t2 = await seedTruck(agencyA, 1000)
    const o = await seedOrder([[10, 10], [10, 10]])
    const p = await savePlan(nx('LJ-started'), [[t1, [[o.lineIds[0], 10]]], [t2, [[o.lineIds[1], 10]]]])
    expect((await approve(dispatcherA, p, 1)).ok === true, 'approve')
    const rows = await jobsOf(p)
    await su(`UPDATE public.agency_jobs SET status = 'accepted' WHERE id = $1`, [rows[0].job_id])
    const c = await cancel(dispatcherA, p, 2)
    expect(c.ok === false && c.error === 'jobs_started', `cancel ${short(c)}`)
    const plan = await planRow(p)
    expect(plan.status === 'approved' && plan.version === 2, `plan ${short(plan)}`)
    const after = await jobsOf(p)
    expect(after[1].job_status === 'pending' && after[1].shipment_status === 'pending' && after[1].revoked_at === null,
      `untouched job changed ${short(after[1])}`)
  })

  await gatedCase('J07. approving a newer version cancels the older version’s pending jobs and creates fresh ones', async () => {
    const name = nx('LJ-versioned')
    const t = await seedTruck(agencyA, 1000)
    const o = await seedOrder([[10, 10]])
    const p1 = await savePlan(name, [[t, [[o.lineIds[0], 10]]]])
    expect((await approve(dispatcherA, p1, 1)).ok === true, 'approve v1')
    const p2 = await savePlan(name, [[t, [[o.lineIds[0], 10]]]])
    const r = await approve(dispatcherA, p2, 1)
    expect(r.ok === true && r.jobs_created === 1, `approve v2 ${short(r)}`)
    expect((await planRow(p1)).status === 'superseded', 'v1 not superseded')
    const old = await jobsOf(p1)
    const fresh = await jobsOf(p2)
    expect(old[0].job_status === 'cancelled' && old[0].shipment_status === 'cancelled', `old ${short(old[0])}`)
    expect(fresh[0].job_status === 'pending' && fresh[0].job_id !== old[0].job_id, `new ${short(fresh[0])}`)
  })

  await gatedCase('J08. a newer version is refused with previous_plan_started when the older plan has a moving job', async () => {
    const name = nx('LJ-blocked')
    const t = await seedTruck(agencyA, 1000)
    const o = await seedOrder([[10, 10]])
    const p1 = await savePlan(name, [[t, [[o.lineIds[0], 10]]]])
    expect((await approve(dispatcherA, p1, 1)).ok === true, 'approve v1')
    const old = await jobsOf(p1)
    await su(`UPDATE public.agency_jobs SET status = 'in_transit' WHERE id = $1`, [old[0].job_id])
    const p2 = await savePlan(name, [[t, [[o.lineIds[0], 10]]]])
    const before = await countAll()
    const r = await approve(dispatcherA, p2, 1)
    const after = await countAll()
    expect(r.ok === false && r.error === 'previous_plan_started', `approve v2 ${short(r)}`)
    expect(JSON.stringify(before) === JSON.stringify(after), `rows written: ${short(before)} -> ${short(after)}`)
    expect((await planRow(p1)).status === 'approved' && (await planRow(p2)).status === 'draft', 'plan states changed')
    expect((await jobsOf(p1))[0].job_status === 'in_transit', 'moving job changed')
  })

  await gatedCase('J09. a dispatcher cannot write the link table directly', async () => {
    const outcome = await asActor(dispatcherA, async () => {
      try {
        await db.query(`DELETE FROM public.agency_load_plan_jobs WHERE plan_id = $1`, [planA])
        return 'allowed'
      } catch (error) {
        return firstLine(error)
      }
    })
    expect(/permission denied/i.test(outcome), `delete outcome: ${outcome}`)
  })

  await gatedCase('J10. the approving dispatcher gets no personal hold on the generated consignments', async () => {
    const shipmentIds = (await su(`SELECT shipment_id FROM public.agency_load_plan_jobs`)).rows.map((r) => r.shipment_id)
    expect(shipmentIds.length > 0, 'no generated consignments to check')
    const seen = await asActor(dispatcherA, async () =>
      (await db.query(`SELECT id FROM public.shipments WHERE id = ANY($1::uuid[])`, [shipmentIds])).rows.length)
    expect(seen === 0, `dispatcher reads ${seen} generated consignments directly`)
    const updated = await asActor(dispatcherA, async () =>
      (await db.query(`UPDATE public.shipments SET goods_description = 'x' WHERE id = ANY($1::uuid[]) RETURNING id`, [shipmentIds])).rows.length)
    expect(updated === 0, `dispatcher updated ${updated} generated consignments directly`)
    const revoke = await asActor(dispatcherA, async () => {
      try {
        await db.query(`SELECT public.revoke_agency_for_shipment($1, $2)`, [shipmentIds[0], agencyA])
        return 'allowed'
      } catch (error) {
        return firstLine(error)
      }
    })
    expect(/not found or access denied/i.test(revoke), `revoke outcome: ${revoke}`)
  })

  const passed = results.filter((r) => r.pass).length
  const failed = results.filter((r) => !r.pass)
  console.log(`\n${passed}/${results.length} cases passed; ${failed.length} failed`)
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
