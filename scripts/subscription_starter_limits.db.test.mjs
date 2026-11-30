#!/usr/bin/env node
/**
 * STARTER LIMITS — 2026-11-29 plan raise. PGlite battery.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM), same boot as the other batteries:
 * the shared BOOTSTRAP roles/schemas, then the full supabase/migrations chain replayed in filename order
 * (agency_subscriptions 026, the limit guard 027, the billing settings table 028, the write guards 035,
 * and 20261129000000_starter_limits.sql included), so every case runs against the CURRENT plan rows.
 *
 * What it pins (owner-approved Starter raise, 2026-11-29; architect review: 3 trucks / 2 staff wall every
 * real prospect with 5-10 trucks in week one):
 *   - subscription_plans Starter: trucks_limit 6, users_limit 3, drivers_limit 12 (still 2 x trucks),
 *     shipments_monthly 200. Prices UNCHANGED: 49900 monthly / 499000 yearly paise.
 *   - Growth and Professional rows unchanged (Growth 20/10/40/500).
 *   - The guard sees the new numbers: 6th truck allowed, 7th refused with SB001 for an active Starter agency.
 *   - The 14-day trial uses the Starter plan row, so agency_subscription_entitlement reports the new limits.
 *
 * The column that feeds the 'orders' limit is public.shipments_monthly: subscription_entitlement_snapshot
 * builds limits.orders_month from it and agency_subscription_assert's order_import branch reads the same
 * column, so one UPDATE covers both (asserted here via the guard boundary, not by function-body grep).
 *
 * Evidence class: local DB only (PGlite, single session). Hosted PostgREST and GoTrue behaviour is not covered.
 *
 * Usage:  node scripts/subscription_starter_limits.db.test.mjs   (from the repo root)
 * Exit 0 = every case passed; any failure exits 1. A missing PGlite install is a loud failure, never a skip.
 */

import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BOOTSTRAP } from './_pgliteBootstrap.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(here, '..')
const PGLITE_BASE = join(REPO_ROOT, 'frontend', 'node_modules', '@electric-sql', 'pglite')
const MIGRATIONS_DIR = join(REPO_ROOT, 'supabase', 'migrations')
const MIGRATION_FILE = '20261129000000_starter_limits.sql'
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

/** Per-case resilience: a failing assertion records FAIL and the battery keeps running. */
async function testCase(name, fn) {
  try {
    await fn()
    record(name, true)
  } catch (error) {
    const message = error && error.message ? error.message.split('\n')[0].slice(0, 240) : String(error)
    record(name, false, message)
  }
}

const CASES = []
function caseN(name, fn) {
  CASES.push({ name, fn })
}

async function applyFiles(files) {
  for (const file of files) {
    const sqlText = readFileSync(join(MIGRATIONS_DIR, file), 'utf8')
    try {
      await db.exec(sqlText)
    } catch (error) {
      const message = error && error.message ? error.message.split('\n')[0] : String(error)
      throw new Error(`migration ${file} failed: ${message}`)
    }
  }
}

// ---------------------------------------------------------------------------
// Ids and role switching (what PostgREST does per request)
// ---------------------------------------------------------------------------
let seq = 0
const uid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`
let nonce = 0
const nx = (prefix) => `${prefix}-${++nonce}`
const genGstin = () => `07ABCDE${1000 + ++seq}A1Z5`

async function actAsService() {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, ['{}'])
}

async function actAs(sub) {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, [
    sub ? JSON.stringify({ sub, role: 'authenticated' }) : '{}',
  ])
  await db.exec('SET ROLE authenticated')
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

/** Superuser statement (service-equivalent fixture write). Always resets the role first. */
async function su(sql, params = []) {
  await actAsService()
  return db.query(sql, params)
}

async function suOne(sql, params = []) {
  return (await su(sql, params)).rows[0]
}

function parseJson(value) {
  return typeof value === 'string' ? JSON.parse(value) : value
}

function parseDetail(detail) {
  if (!detail) return null
  if (typeof detail === 'object') return detail
  try {
    return JSON.parse(detail)
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// Fixture builders (superuser)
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
    `INSERT INTO public.transport_agencies (id, user_id, company_name, city, status, gstin, pan_number, created_at)
     VALUES ($1, $2, $3, 'Delhi', $4, $5, $6, now())`,
    [id, userId, `${tag} Transport Pvt Ltd`, status, genGstin(), `ABCDE${String(1000 + (seq % 9000)).padStart(4, '0')}Q`]
  )
  return id
}

/** Subscription row seeded by superuser (agency-keyed). */
async function insertSub({ agencyId, userId, plan, status }) {
  const id = uid()
  await su(
    `INSERT INTO public.subscriptions
       (id, user_id, agency_id, plan_id, status, billing_cycle, current_period_start, current_period_end)
     VALUES ($1, $2, $3, (SELECT id FROM public.subscription_plans WHERE name = $4), $5, 'monthly',
             now(), now() + interval '30 days')`,
    [id, userId, agencyId, plan, status]
  )
  return id
}

async function mkAgency(tag, o = {}) {
  const { status = 'approved', plan = 'Starter', subStatus = 'active' } = o
  const owner = await createUser(tag)
  const agency = await createAgencyRow(owner, tag, status)
  let sub = null
  if (plan) sub = await insertSub({ agencyId: agency, userId: owner, plan, status: subStatus })
  return { owner, agency, sub }
}

async function addTrucks(agencyId, n) {
  if (n <= 0) return
  await su(
    `INSERT INTO public.agency_trucks (id, agency_id, vehicle_type, rc_number)
     SELECT gen_random_uuid(), $1, 'eicher_14ft', 'ST-RC-' || $2 || '-' || g FROM generate_series(1, $3) g`,
    [agencyId, nx('t'), n]
  )
}

async function ensureAgreement(agencyId) {
  const row = await suOne(
    `INSERT INTO public.agency_client_agreements (id, agency_id, client_name, status, idempotency_key)
     VALUES (gen_random_uuid(), $1, 'ST Client', 'active', $2) RETURNING id`,
    [agencyId, nx('st-agr')]
  )
  return row.id
}

async function addOrders(agencyId, n, tsSql = 'now()') {
  if (n <= 0) return
  const agreementId = await ensureAgreement(agencyId)
  await su(
    `INSERT INTO public.agency_orders (id, agency_id, agreement_id, client_order_ref, status, version, created_at)
     SELECT gen_random_uuid(), $1, $2, 'ST-' || $3 || '-' || g, 'draft', 1, ${tsSql}
       FROM generate_series(1, $4) g`,
    [agencyId, agreementId, nx('o'), n]
  )
}

async function setEnforcement(on) {
  await su(`UPDATE public.platform_billing_settings SET enforcement_enabled = $1`, [on])
}

async function enforcedAgency(tag, o = {}) {
  await setEnforcement(true)
  return mkAgency(tag, o)
}

// ---------------------------------------------------------------------------
// Call helpers
// ---------------------------------------------------------------------------
const TRIAL_SQL = 'SELECT public.agency_subscription_start_trial() AS r'
const ENT_SQL = 'SELECT public.agency_subscription_entitlement() AS r'

/** Runs an RPC as `userId`. Returns {raised, code, message} or {raised:false, value}. */
async function callAs(userId, sql, params = []) {
  return asActor(userId, async () => {
    try {
      const res = await db.query(sql, params)
      return { raised: false, value: parseJson(res.rows[0].r) }
    } catch (error) {
      return { raised: true, code: error.code || null, message: firstLine(error) }
    }
  })
}

/**
 * Calls the guard as superuser (service-internal). Returns {raised, code, message, detail}.
 * detail is the parsed DETAIL JSON or null.
 */
async function guard(agencyId, action, add) {
  await actAsService()
  try {
    await db.query('SELECT public.agency_subscription_assert($1::uuid, $2::text, $3::int)', [agencyId, action, add])
    return { raised: false }
  } catch (error) {
    return {
      raised: true,
      code: error.code || null,
      message: firstLine(error),
      detail: parseDetail(error.detail),
    }
  }
}

function describe(res) {
  return res.raised ? `${res.code} ${res.message}` : 'no error'
}

function expectAllowed(res, label) {
  expect(!res.raised, `${label}: expected allowed, got ${describe(res)}`)
}

function expectBlocked(res, code, label) {
  expect(
    res.raised && res.code === code && res.message.startsWith(code),
    `${label}: expected ${code}, got ${describe(res)}`
  )
}

function expectDetail(res, expected, label) {
  const d = res.detail
  expect(d && typeof d === 'object', `${label}: DETAIL is not JSON (${JSON.stringify(res.detail)})`)
  for (const key of ['code', 'resource', 'limit', 'used', 'plan', 'status']) {
    expect(key in d, `${label}: DETAIL is missing key "${key}"`)
  }
  for (const [key, value] of Object.entries(expected)) {
    expect(d[key] === value, `${label}: DETAIL.${key} expected ${JSON.stringify(value)}, got ${JSON.stringify(d[key])}`)
  }
}

function describeValue(res) {
  return res.raised ? `raised ${res.code} ${res.message}` : JSON.stringify(res.value)
}

// ===========================================================================
// Cases
// ===========================================================================

caseN('ST01. the full migration chain (20261129000000_starter_limits.sql included) applies cleanly', async () => {
  expect(MIGRATION_PRESENT, `migration ${MIGRATION_FILE} is missing`)
})

caseN('ST02. Starter plan row: trucks_limit 6, users_limit 3, drivers_limit 12, shipments_monthly 200', async () => {
  const row = await suOne(
    `SELECT trucks_limit, users_limit, drivers_limit, shipments_monthly
       FROM public.subscription_plans WHERE tier = 'starter' AND is_active IS NOT FALSE`
  )
  expect(row, 'no active Starter plan row')
  expect(
    row.trucks_limit === 6 && row.users_limit === 3 && row.drivers_limit === 12 && row.shipments_monthly === 200,
    `Starter row is ${JSON.stringify(row)}`
  )
})

caseN('ST03. Starter price unchanged: 49900 monthly, 499000 yearly paise (10 x monthly)', async () => {
  const row = await suOne(
    `SELECT price_monthly, price_yearly FROM public.subscription_plans WHERE tier = 'starter'`
  )
  expect(row.price_monthly === 49900 && row.price_yearly === 499000, `Starter price is ${JSON.stringify(row)}`)
  expect(row.price_yearly === 10 * row.price_monthly, 'Starter price_yearly is not 10 x price_monthly')
})

caseN('ST04. Growth unchanged: trucks 20, staff 10, drivers 40, orders 500, price 199900/1999000', async () => {
  const row = await suOne(
    `SELECT trucks_limit, users_limit, drivers_limit, shipments_monthly, price_monthly, price_yearly
       FROM public.subscription_plans WHERE tier = 'growth'`
  )
  expect(
    row.trucks_limit === 20 && row.users_limit === 10 && row.drivers_limit === 40 && row.shipments_monthly === 500,
    `Growth limits are ${JSON.stringify(row)}`
  )
  expect(row.price_monthly === 199900 && row.price_yearly === 1999000, `Growth price is ${JSON.stringify(row)}`)
})

caseN('ST05. Professional unchanged: trucks 50, staff 25, drivers 100, orders 2000, price 499900/4999000', async () => {
  const row = await suOne(
    `SELECT trucks_limit, users_limit, drivers_limit, shipments_monthly, price_monthly, price_yearly
       FROM public.subscription_plans WHERE tier = 'professional'`
  )
  expect(
    row.trucks_limit === 50 && row.users_limit === 25 && row.drivers_limit === 100 && row.shipments_monthly === 2000,
    `Professional limits are ${JSON.stringify(row)}`
  )
  expect(row.price_monthly === 499900 && row.price_yearly === 4999000, `Professional price is ${JSON.stringify(row)}`)
})

caseN('ST06. guard sees the new limit: 5 trucks used, the 6th is allowed for an active Starter agency', async () => {
  const { agency } = await enforcedAgency('st-6th-truck')
  await addTrucks(agency, 5)
  expectAllowed(await guard(agency, 'truck_add', 1), 'truck_add 5 -> 6')
})

caseN('ST07. guard sees the new limit: 6 trucks used, the 7th is refused with SB001', async () => {
  const { agency } = await enforcedAgency('st-7th-truck')
  await addTrucks(agency, 6)
  const res = await guard(agency, 'truck_add', 1)
  expectBlocked(res, 'SB001', 'truck_add 6 -> 7')
  expectDetail(res, { code: 'SB001', resource: 'trucks', limit: 6, used: 6, plan: 'starter', status: 'active' }, 'trucks SB001')
})

caseN('ST08. orders: 200 this month is allowed, the 201st is refused with SB001 (shipments_monthly feeds orders_month)', async () => {
  const { agency } = await enforcedAgency('st-orders')
  expectAllowed(await guard(agency, 'order_import', 200), 'order_import 0 + 200')
  await addOrders(agency, 200)
  const res = await guard(agency, 'order_import', 1)
  expectBlocked(res, 'SB001', 'order_import 200 + 1')
  expectDetail(res, { code: 'SB001', resource: 'orders_month', limit: 200, used: 200, plan: 'starter', status: 'active' }, 'orders SB001')
})

caseN('ST09. entitlement of an active Starter agency reports the new limits', async () => {
  const { owner } = await enforcedAgency('st-ent-active')
  const v = (await callAs(owner, ENT_SQL)).value
  const l = v.limits || {}
  expect(v.status === 'active' && v.plan_tier === 'starter' && v.ok === true, JSON.stringify(v))
  expect(l.trucks === 6 && l.staff === 3 && l.drivers === 12 && l.orders_month === 200, `limits=${JSON.stringify(l)}`)
})

caseN('ST10. the 14-day trial path gives a Starter trial with the new limits via agency_subscription_entitlement', async () => {
  const owner = await createUser('st-trial-owner')
  const agency = await createAgencyRow(owner, 'st-trial', 'approved')
  const started = await callAs(owner, TRIAL_SQL)
  expect(!started.raised && started.value && started.value.ok === true, `start_trial: ${describeValue(started)}`)
  expect(started.value.plan_tier === 'starter' && started.value.status === 'trial', JSON.stringify(started.value))
  const v = (await callAs(owner, ENT_SQL)).value
  const l = v.limits || {}
  expect(v.status === 'trial' && v.plan_tier === 'starter' && v.can_write === true, JSON.stringify(v))
  expect(l.trucks === 6 && l.staff === 3 && l.drivers === 12 && l.orders_month === 200, `limits=${JSON.stringify(l)}`)
})

caseN('ST11. the trial guard is already at the new limit: 6 trucks used, the 7th is refused (trial inherits the raise)', async () => {
  const { agency } = await enforcedAgency('st-trial-limit', { subStatus: 'trial' })
  await addTrucks(agency, 6)
  const res = await guard(agency, 'truck_add', 1)
  expectBlocked(res, 'SB001', 'trial truck_add 6 -> 7')
  expectDetail(res, { code: 'SB001', resource: 'trucks', limit: 6, used: 6, plan: 'starter', status: 'trial' }, 'trial SB001')
})

// ===========================================================================
// Main
// ===========================================================================
async function main() {
  await db.exec(BOOTSTRAP)
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
  await applyFiles(files)

  const version = (await db.query('SELECT version() AS v')).rows[0].v
  console.log(`engine: ${version.split(',')[0]}`)
  console.log(`migrations applied: ${files.length} (last=${files[files.length - 1]})`)
  console.log(`migration ${MIGRATION_FILE}: ${MIGRATION_PRESENT ? 'applied in the chain' : 'MISSING'}`)

  for (const c of CASES) await testCase(c.name, c.fn)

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
