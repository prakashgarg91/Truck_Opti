#!/usr/bin/env node
/**
 * Payables subscription write guards (follow-up to issue #71) - PGlite battery on a REAL PostgreSQL engine.
 *
 * LEVEL: SQL-level proof. It replays the whole supabase/migrations chain (including
 * 20261208010000_payables_subscription_guard.sql) and drives the seven payables commands as the
 * authenticated role, the way PostgREST does per request.
 *
 * Proves: with enforcement ON, an expired (or unsubscribed) agency is refused record_add (vendor save,
 * bill create, advance give) with SB002 and DETAIL resource 'records', and refused settle (payment record,
 * advance recover, bill cancel, advance cancel) with SB002 and resource 'settlement', with no row written.
 * Grace allows settle but not record_add. Active allows both. Forbidden scope still answers before the guard.
 * With enforcement OFF (the default) every command behaves as before, including for an expired agency.
 *
 * Evidence class: local DB only (PGlite, single session). No plan-tier gate is tested (none is applied).
 * Hosted PostgREST, GoTrue and concurrency are NOT covered here.
 *
 * Usage:  node scripts/payables_subscription_guard.db.test.mjs   (from the repo root)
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
const GUARD_MIGRATION = '20261208010000_payables_subscription_guard.sql'

if (!existsSync(PGLITE_BASE)) {
  console.error('FAIL: PGlite not found at ' + PGLITE_BASE + ' - run `npm ci` in frontend/ first.')
  process.exit(1)
}

const { PGlite } = await import(pathToFileURL(join(PGLITE_BASE, 'dist', 'index.js')).href)
const { uuid_ossp } = await import(pathToFileURL(join(PGLITE_BASE, 'dist', 'contrib', 'uuid_ossp.js')).href)

const db = await PGlite.create({ extensions: { uuid_ossp } })
const results = []

function record(name, pass, detail = '') {
  results.push({ name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` - ${detail}` : ''}`)
}

function expect(cond, message) {
  if (!cond) throw new Error(message)
}

/** First line of an error with the harness annotation removed. */
function firstLine(error) {
  const raw = error && error.message ? error.message : String(error)
  return raw.split('\n')[0].trim()
}

async function testCase(name, fn) {
  try {
    await fn()
    record(name, true)
  } catch (error) {
    record(name, false, firstLine(error).slice(0, 260))
  }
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
// Role switching (what PostgREST does per request)
// ---------------------------------------------------------------------------
let seq = 0
const uid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`
let nonce = 0
const nx = (prefix) => `${prefix}-${++nonce}`

/**
 * Each actor call is one transaction (what PostgREST does per request): SET LOCAL ROLE and the JWT claims
 * end with the transaction, so a refused command cannot leave the session in another role. Commit on the
 * way out; a refused command has already aborted its transaction, and COMMIT then rolls it back.
 * (Session-level SET ROLE / RESET ROLE was tried first: after a refusal the reset did not take effect and
 * RLS hid the fixtures from later superuser reads.)
 */
async function asActor(userId, fn) {
  return db.transaction(async (tx) => {
    await tx.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: userId, role: 'authenticated' })])
    await tx.query('SET LOCAL ROLE authenticated')
    return fn(tx)
  })
}

/** Superuser statement (migration-owner equivalent). Runs outside any actor transaction. */
async function su(sql, params = []) {
  const who = (await db.query(`SELECT current_user::text AS cu, session_user::text AS su`)).rows[0]
  if (who.cu !== who.su) throw new Error(`harness: superuser context lost (current_user=${who.cu})`)
  return db.query(sql, params)
}

async function suOne(sql, params = []) {
  return (await su(sql, params)).rows[0]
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

/** Agency + owner + optional subscription (subStatus null = no subscription at all). */
async function mkAgency(tag, subStatus) {
  const owner = await createUser(tag)
  const agency = uid()
  await su(
    `INSERT INTO public.transport_agencies (id, user_id, company_name, city, status, gstin, pan_number)
     VALUES ($1, $2, $3, 'Delhi', 'approved', $4, $5)`,
    [agency, owner, `${tag} Transport Pvt Ltd`, `07ABCDE${1000 + seq}A1Z5`, `ABCDE${4000 + seq}Q`]
  )
  if (subStatus) {
    await su(
      `INSERT INTO public.subscriptions
         (id, user_id, agency_id, plan_id, status, billing_cycle, current_period_start, current_period_end)
       VALUES ($1, $2, $3, (SELECT id FROM public.subscription_plans WHERE name = 'Starter'), $4, 'monthly',
               now(), now() + interval '30 days')`,
      [uid(), owner, agency, subStatus]
    )
  }
  return agency
}

async function seedStaff(agencyId, tag, scope) {
  const userId = await createUser(tag)
  await su(
    `INSERT INTO public.agency_memberships (id, agency_id, user_id, scope, status) VALUES ($1, $2, $3, $4, 'active')`,
    [uid(), agencyId, userId, scope]
  )
  return userId
}

/** A vendor, two open bills, one employed driver and two open advances. Built as superuser. */
async function seedLedger(agencyId, tag) {
  const vendor = uid()
  await su(`INSERT INTO public.agency_vendors (id, agency_id, name) VALUES ($1, $2, $3)`, [vendor, agencyId, nx(`${tag} Vendor`)])
  const billPay = uid()
  const billCancel = uid()
  for (const id of [billPay, billCancel]) {
    await su(
      `INSERT INTO public.agency_vendor_bills (id, agency_id, vendor_id, bill_no, bill_date, amount_paise, idempotency_key)
       VALUES ($1, $2, $3, $4, '2025-06-01', 500000, $5)`,
      [id, agencyId, vendor, nx('BILL'), nx('seed-bill')]
    )
  }
  const driver = uid()
  await su(
    `INSERT INTO public.drivers (id, full_name, phone, vehicle_type, home_city, rating, total_trips, status, pan_number)
     VALUES ($1, $2, $3, 'tata_407', 'Pune', 4.50, 12, 'approved', 'QWERT1234Y')`,
    [driver, nx('Driver'), `9${String(100000000 + seq).padStart(9, '0')}`]
  )
  await su(`INSERT INTO public.agency_driver_employment (agency_id, driver_id, status) VALUES ($1, $2, 'active')`, [agencyId, driver])
  const advRecover = uid()
  const advCancel = uid()
  for (const id of [advRecover, advCancel]) {
    await su(
      `INSERT INTO public.agency_driver_advances (id, agency_id, driver_id, amount_paise, given_on, idempotency_key)
       VALUES ($1, $2, $3, 200000, '2025-06-01', $4)`,
      [id, agencyId, driver, nx('seed-adv')]
    )
  }
  return { vendor, billPay, billCancel, driver, advRecover, advCancel }
}

async function setEnforcement(on) {
  await su(`UPDATE public.platform_billing_settings SET enforcement_enabled = $1`, [on])
}

async function countRows(sql, params = []) {
  return Number((await suOne(sql, params)).n)
}

// ---------------------------------------------------------------------------
// Command wrappers. Each returns {raised:false, value} or {raised:true, code, message, detail}.
// ---------------------------------------------------------------------------
const SQL = {
  save: `SELECT public.agency_vendor_save($1::uuid, $2::text, NULL::text, NULL::text, NULL::integer) AS r`,
  bill: `SELECT public.agency_vendor_bill_create($1::uuid, NULL::uuid, $2::text, '2025-06-01'::date, 300000::bigint, NULL::text, $3::text) AS r`,
  give: `SELECT public.agency_driver_advance_give($1::uuid, 100000::bigint, '2025-06-01'::date, NULL::text, $2::text) AS r`,
  pay: `SELECT public.agency_vendor_payment_record($1::uuid, 100000::bigint, '2025-06-01'::date, 'bank'::text, NULL::text, $2::text) AS r`,
  recover: `SELECT public.agency_driver_advance_recover($1::uuid, 50000::bigint, '2025-06-01'::date, NULL::text, $2::text) AS r`,
  billCancel: `SELECT public.agency_vendor_bill_cancel($1::uuid) AS r`,
  advCancel: `SELECT public.agency_driver_advance_cancel($1::uuid) AS r`,
}

/** One command as `userId`. A raise rolls the request transaction back and comes back as {raised:true,...}. */
async function call(userId, sql, params) {
  try {
    const res = await asActor(userId, (tx) => tx.query(sql, params))
    return { raised: false, value: parseJson(res.rows[0].r) }
  } catch (error) {
    return {
      raised: true,
      code: error.code || null,
      message: firstLine(error),
      detail: parseDetail(error.detail),
    }
  }
}

const save = (u, name = nx('Vendor')) => call(u, SQL.save, [null, name])
const bill = (u, vendor) => call(u, SQL.bill, [vendor, nx('BN'), nx('bill-key')])
const give = (u, driver) => call(u, SQL.give, [driver, nx('adv-key')])
const pay = (u, billId) => call(u, SQL.pay, [billId, nx('pay-key')])
const recover = (u, advId) => call(u, SQL.recover, [advId, nx('rec-key')])
const billCancel = (u, billId) => call(u, SQL.billCancel, [billId])
const advCancel = (u, advId) => call(u, SQL.advCancel, [advId])

function expectRefused(res, resource, label) {
  expect(res.raised && res.code === 'SB002', `${label}: expected SB002, got ${res.raised ? res.message : 'success'}`)
  expect(
    res.detail && res.detail.code === 'SB002' && res.detail.resource === resource,
    `${label}: expected DETAIL resource ${resource}, got ${JSON.stringify(res.detail)}`
  )
}

function expectAllowed(res, label) {
  expect(!res.raised, `${label}: expected success, got ${res.raised ? res.message : ''}`)
  expect(res.value && res.value.ok === true, `${label}: expected ok:true, got ${JSON.stringify(res.value).slice(0, 200)}`)
}

/** Runs every check and reports all failures in one case. */
function gatherRefusals(checks) {
  const failures = []
  for (const [label, check] of checks) {
    try {
      check()
    } catch (e) {
      failures.push(`${label}: ${firstLine(e)}`)
    }
  }
  expect(failures.length === 0, failures.join(' ; '))
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
  await db.exec(BOOTSTRAP)
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
  expect(files.includes(GUARD_MIGRATION), `missing ${GUARD_MIGRATION}`)
  for (const file of files) {
    try {
      await db.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'))
    } catch (error) {
      throw new Error(`migration ${file} failed: ${firstLine(error)}`)
    }
  }
  console.log(`Applied ${files.length} migrations.`)

  // One agency per subscription state. Finance staff on each; fleet_manager on the expired one.
  const aActive = await mkAgency('pg-active', 'active')
  const aGrace = await mkAgency('pg-grace', 'grace')
  const aExpired = await mkAgency('pg-expired', 'expired')
  const aNone = await mkAgency('pg-none', null)
  const finActive = await seedStaff(aActive, 'pg-fin-active', 'finance')
  const finGrace = await seedStaff(aGrace, 'pg-fin-grace', 'finance')
  const finExpired = await seedStaff(aExpired, 'pg-fin-expired', 'finance')
  const finNone = await seedStaff(aNone, 'pg-fin-none', 'finance')
  const fleetExpired = await seedStaff(aExpired, 'pg-fleet-expired', 'fleet_manager')
  const L = {
    active: await seedLedger(aActive, 'act'),
    grace: await seedLedger(aGrace, 'gra'),
    expired: await seedLedger(aExpired, 'exp'),
    none: await seedLedger(aNone, 'non'),
    expiredOff: await seedLedger(aExpired, 'off'),
  }

  const ROWS_SQL = `SELECT (SELECT count(*) FROM public.agency_vendors WHERE agency_id = $1)
                          + (SELECT count(*) FROM public.agency_vendor_bills WHERE agency_id = $1)
                          + (SELECT count(*) FROM public.agency_driver_advances WHERE agency_id = $1) AS n`

  // -------------------------------------------------------------------------
  // Enforcement OFF (default): nothing changes, even for an expired agency.
  await setEnforcement(false)

  await testCase('Q01. enforcement OFF: expired agency still saves a vendor, creates a bill and gives an advance', async () => {
    expectAllowed(await save(finExpired), 'vendor save')
    expectAllowed(await bill(finExpired, L.expiredOff.vendor), 'bill create')
    expectAllowed(await give(finExpired, L.expiredOff.driver), 'advance give')
  })

  await testCase('Q02. enforcement OFF: expired agency still settles (payment, recovery, both cancels)', async () => {
    expectAllowed(await pay(finExpired, L.expiredOff.billPay), 'payment record')
    expectAllowed(await recover(finExpired, L.expiredOff.advRecover), 'advance recover')
    expectAllowed(await billCancel(finExpired, L.expiredOff.billCancel), 'bill cancel')
    expectAllowed(await advCancel(finExpired, L.expiredOff.advCancel), 'advance cancel')
  })

  // -------------------------------------------------------------------------
  // Enforcement ON.
  await setEnforcement(true)

  await testCase('Q03. enforcement ON, active: record_add and settle commands succeed', async () => {
    expectAllowed(await save(finActive), 'vendor save')
    expectAllowed(await bill(finActive, L.active.vendor), 'bill create')
    expectAllowed(await give(finActive, L.active.driver), 'advance give')
    expectAllowed(await pay(finActive, L.active.billPay), 'payment record')
    expectAllowed(await recover(finActive, L.active.advRecover), 'advance recover')
    expectAllowed(await billCancel(finActive, L.active.billCancel), 'bill cancel')
    expectAllowed(await advCancel(finActive, L.active.advCancel), 'advance cancel')
  })

  await testCase('Q04. enforcement ON, expired: record_add (save, bill, advance give) refused with SB002 resource records', async () => {
    gatherRefusals([
      ['vendor save', async () => expectRefused(await save(finExpired), 'records', 'vendor save')],
      ['bill create', async () => expectRefused(await bill(finExpired, L.expired.vendor), 'records', 'bill create')],
      ['advance give', async () => expectRefused(await give(finExpired, L.expired.driver), 'records', 'advance give')],
    ])
  })

  await testCase('Q05. enforcement ON, expired: settle commands refused with SB002 resource settlement', async () => {
    gatherRefusals([
      ['payment record', async () => expectRefused(await pay(finExpired, L.expired.billPay), 'settlement', 'payment record')],
      ['advance recover', async () => expectRefused(await recover(finExpired, L.expired.advRecover), 'settlement', 'advance recover')],
      ['bill cancel', async () => expectRefused(await billCancel(finExpired, L.expired.billCancel), 'settlement', 'bill cancel')],
      ['advance cancel', async () => expectRefused(await advCancel(finExpired, L.expired.advCancel), 'settlement', 'advance cancel')],
    ])
  })

  await testCase('Q06. enforcement ON, expired: refused record_add writes no vendor, bill or advance row', async () => {
    const before = await countRows(ROWS_SQL, [aExpired])
    const name = nx('Refused Vendor')
    expectRefused(await save(finExpired, name), 'records', 'vendor save')
    expectRefused(await bill(finExpired, L.expired.vendor), 'records', 'bill create')
    expectRefused(await give(finExpired, L.expired.driver), 'records', 'advance give')
    const after = await countRows(ROWS_SQL, [aExpired])
    expect(before === after, `row count changed from ${before} to ${after}`)
    const named = await countRows(`SELECT count(*) AS n FROM public.agency_vendors WHERE name = $1`, [name])
    expect(named === 0, 'refused vendor save still inserted a row')
  })

  await testCase('Q07. enforcement ON, grace: record_add refused (records) but settle is allowed', async () => {
    gatherRefusals([
      ['vendor save', async () => expectRefused(await save(finGrace), 'records', 'vendor save')],
      ['bill create', async () => expectRefused(await bill(finGrace, L.grace.vendor), 'records', 'bill create')],
      ['advance give', async () => expectRefused(await give(finGrace, L.grace.driver), 'records', 'advance give')],
    ])
    expectAllowed(await pay(finGrace, L.grace.billPay), 'payment record')
    expectAllowed(await recover(finGrace, L.grace.advRecover), 'advance recover')
    expectAllowed(await billCancel(finGrace, L.grace.billCancel), 'bill cancel')
    expectAllowed(await advCancel(finGrace, L.grace.advCancel), 'advance cancel')
  })

  await testCase('Q08. enforcement ON, no subscription: record_add refused (records) and settle refused (settlement)', async () => {
    expectRefused(await save(finNone), 'records', 'vendor save')
    expectRefused(await give(finNone, L.none.driver), 'records', 'advance give')
    expectRefused(await pay(finNone, L.none.billPay), 'settlement', 'payment record')
    expectRefused(await advCancel(finNone, L.none.advCancel), 'settlement', 'advance cancel')
  })

  await testCase('Q09. enforcement ON, expired: forbidden scope still answers before the guard (no SB002)', async () => {
    const res = await save(fleetExpired)
    expect(
      !res.raised && res.value.ok === false && res.value.error === 'forbidden_scope',
      `expected forbidden_scope, got ${JSON.stringify(res.value ?? res.message).slice(0, 200)}`
    )
  })

  await testCase('Q10. enforcement back OFF: the expired agency is allowed again (no lingering refusal)', async () => {
    await setEnforcement(false)
    expectAllowed(await save(finExpired), 'vendor save with enforcement OFF')
  })

  await setEnforcement(false)

  // Summary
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
  console.error('FAIL: harness error:', firstLine(error))
  ok = false
}
process.exit(ok ? 0 : 1)
