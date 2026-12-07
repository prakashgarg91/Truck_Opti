#!/usr/bin/env node
/**
 * MONEY-17: admin_billing_pending_orders — red-first PGlite battery.
 *
 * Changing the platform GST registration or state code refuses activation of any subscription order priced under
 * the old values (billing_settings_changed in subscription_activate_payment), even after the buyer paid. The
 * billing settings page needs to warn before such a save, so an admin-only reader counts the open orders.
 *
 * Pinned contract: public.admin_billing_pending_orders(p_state_code text DEFAULT NULL, p_gst_registered boolean
 * DEFAULT NULL) RETURNS jsonb, SECURITY DEFINER, STABLE, search_path = public, pg_temp, EXECUTE for authenticated
 * and service_role only (never PUBLIC or anon). Admin only (public.is_admin_user()); anyone else, including no
 * sign-in claim, gets exactly {ok:false,error:'forbidden'}.
 *   -> {ok:true, pending: n, affected: m | null}
 *   pending  = agency subscription orders (payment_history.agency_id NOT NULL) in status 'pending' created in the
 *              last 24 hours (the same window the coupon reservation uses).
 *   affected = of those, the orders subscription_activate_payment would refuse as billing_settings_changed if the
 *              settings held p_state_code and p_gst_registered (same predicate). NULL when either argument is NULL.
 * Read-only: no row changes. The payment_history table stays closed to an admin session.
 *
 * Evidence class: local DB only (PGlite, single session).
 * Usage:  node scripts/admin_billing_pending_orders.db.test.mjs   (from the repo root)
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BOOTSTRAP } from './_pgliteBootstrap.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(here, '..')
const PGLITE_BASE = join(REPO_ROOT, 'frontend', 'node_modules', '@electric-sql', 'pglite')
const MIGRATIONS_DIR = join(REPO_ROOT, 'supabase', 'migrations')
const MIGRATION_FILE = '20261212070000_admin_billing_pending_orders.sql'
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

/** Resolves true when the call is refused (raised, or returned ok:false), false when it was accepted. */
async function refusedOrNotOk(promise) {
  try {
    const r = await promise
    return Boolean(r && r.ok === false)
  } catch {
    return true
  }
}

/** Passes only when the reply is exactly {ok:false, error: code}. */
function expectError(r, code) {
  expect(r && r.ok === false && r.error === code, `expected {ok:false,error:'${code}'}, got ${JSON.stringify(r)}`)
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

/** Every case that touches the new functions is gated on the migration file being present. */
async function gatedCase(name, fn) {
  await testCase(name, async () => {
    if (!MIGRATION_PRESENT) {
      throw new Error(`red: migration ${MIGRATION_FILE} is missing, so admin_billing_pending_orders does not exist yet`)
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

// ---------------------------------------------------------------------------
// Fixtures (superuser). Only pre-existing tables are touched in setup.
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



// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
const FN = 'admin_billing_pending_orders'
let adminU, plainU, ownerU, agencyId, planId

async function seedOrder(orderId, { status = 'pending', age = '1 hour', supplier = '07', pos = '07', registered = true, agency = true } = {}) {
  const meta = { payment_provider: 'razorpay', priced_by: 'server' }
  if (supplier !== undefined) meta.supplier_state_code = supplier
  if (pos !== undefined) meta.pos_state_code = pos
  if (registered !== undefined) meta.gst_registered = registered
  await su(
    `INSERT INTO public.payment_history (user_id, agency_id, plan_id, billing_cycle, subtotal_paise, discount_paise,
       cgst_paise, sgst_paise, igst_paise, amount, currency, payment_method, status, razorpay_order_id, metadata, created_at,
       razorpay_payment_id, subscription_id, subscription_invoice_id)
     VALUES ($1, $2, $3, 'monthly', 100000, 0, 9000, 9000, 0, 118000, 'INR', 'upi', $4, $5, $6::jsonb, now() - $7::interval,
       NULL, NULL, NULL)`,
    [ownerU, agency ? agencyId : null, agency ? planId : null, status, orderId, JSON.stringify(meta), age]
  )
}

async function setupFixtures() {
  adminU = await createUser('po-admin')
  await su(`UPDATE public.users SET role = 'admin' WHERE id = $1`, [adminU])
  plainU = await createUser('po-plain')
  ownerU = await createUser('po-owner')
  agencyId = await createAgencyRow(ownerU, 'PO', 'approved')
  planId = (await suOne(`SELECT id FROM public.subscription_plans WHERE tier = 'starter'`)).id
  await su(`UPDATE public.platform_billing_settings
               SET legal_name = 'Platform Pvt Ltd', gstin = '07ABCDE1234F1Z5', address = '1 Ring Road, Delhi',
                   state_code = '07', gst_registered = true`)

  await seedOrder('order_po_match')                                       // priced under 07 / registered
  await seedOrder('order_po_match2')                                      // priced under 07 / registered
  await seedOrder('order_po_unreg', { registered: false })                // priced while unregistered
  await seedOrder('order_po_legacy', { registered: undefined })           // no marker: treated as registered
  await seedOrder('order_po_old', { age: '30 hours' })                    // older than 24 hours: not counted
  await seedOrder('order_po_paid', { status: 'failed' })                  // not pending: not counted
}

async function callAs(userId, sql) {
  return asActor(userId, async () => parseJson((await db.query(sql)).rows[0].r))
}
const CALL = (state, reg) =>
  `SELECT public.admin_billing_pending_orders(${state === null ? 'NULL' : `'${state}'`}, ${reg === null ? 'NULL' : reg}) AS r`

async function main() {
  await db.exec(BOOTSTRAP)
  const applied = await applyMigrations()
  console.log(`migrations applied: ${applied.length} (last=${applied[applied.length - 1]})`)
  console.log(`migration ${MIGRATION_FILE}: ${MIGRATION_PRESENT ? 'present' : 'MISSING'}`)
  await setupFixtures()

  await testCase(`P01. migration file ${MIGRATION_FILE} is present`, async () => {
    expect(MIGRATION_PRESENT, `migration ${MIGRATION_FILE} is missing (not written yet)`)
  })

  await gatedCase('P02. one overload, jsonb, SECURITY DEFINER, STABLE, pinned search_path, the pinned arguments', async () => {
    const rows = (await su(
      `SELECT pg_get_function_result(p.oid) AS res, p.prosecdef AS sd, p.provolatile AS vol,
              pg_get_function_arguments(p.oid) AS args, array_to_string(p.proconfig, ',') AS cfg
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = $1`, [FN]
    )).rows
    expect(rows.length === 1, `expected one overload, got ${rows.length}`)
    const r = rows[0]
    expect(r.res === 'jsonb' && r.sd === true && r.vol === 's', JSON.stringify(r))
    expect(r.args === 'p_state_code text DEFAULT NULL::text, p_gst_registered boolean DEFAULT NULL::boolean', r.args)
    expect(/search_path=public, pg_temp/.test(r.cfg || ''), r.cfg)
  })

  await gatedCase('P03. EXECUTE: authenticated and service_role yes; anon and PUBLIC no', async () => {
    const row = await suOne(
      `SELECT has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth, has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
              has_function_privilege('service_role', p.oid, 'EXECUTE') AS svc,
              (SELECT count(*)::int FROM aclexplode(p.proacl) a WHERE a.grantee = 0) AS pub
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = $1`, [FN]
    )
    expect(row.auth === true && row.svc === true && row.anon === false && Number(row.pub) === 0, JSON.stringify(row))
  })

  await gatedCase('P04. anon is denied; a plain user, the agency owner and a missing claim get exactly forbidden', async () => {
    await gather([
      ['anon', async () => {
        let refused = false
        try { await asAnon(CALL('07', true)) } catch { refused = true }
        expect(refused, 'anon call was accepted')
      }],
      ['plain', async () => {
        const r = await callAs(plainU, CALL('07', true))
        expectError(r, 'forbidden')
        expect(JSON.stringify(Object.keys(r).sort()) === JSON.stringify(['error', 'ok']), `extra keys ${Object.keys(r)}`)
      }],
      ['owner', async () => expectError(await callAs(ownerU, CALL('27', true)), 'forbidden')],
      ['no claim', async () => expectError(await callAs(null, CALL('07', true)), 'forbidden')],
    ])
  })

  await gatedCase('P05. pending counts agency orders still pending from the last 24 hours only', async () => {
    const r = await callAs(adminU, CALL(null, null))
    expect(r.ok === true && r.pending === 4 && r.affected === null, JSON.stringify(r))
  })

  await gatedCase('P06. unchanged settings: only the order priced while unregistered would be refused', async () => {
    const r = await callAs(adminU, CALL('07', true))
    expect(r.ok === true && r.pending === 4 && r.affected === 1, JSON.stringify(r))
  })

  await gatedCase('P07. a new state code puts every pending order at risk', async () => {
    const r = await callAs(adminU, CALL('27', true))
    expect(r.ok === true && r.affected === 4, JSON.stringify(r))
  })

  await gatedCase('P08. switching to unregistered puts the registered and unmarked orders at risk', async () => {
    const r = await callAs(adminU, CALL('07', false))
    expect(r.ok === true && r.affected === 3, JSON.stringify(r))
  })

  await gatedCase('P09. the count matches activation: after the state moves, a counted order is refused as billing_settings_changed', async () => {
    const predicted = (await callAs(adminU, CALL('27', true))).affected
    await su(`UPDATE public.platform_billing_settings SET gstin = '27ABCDE1234F1Z5', state_code = '27'`)
    try {
      const r = parseJson((await su(
        `SELECT public.subscription_activate_payment('order_po_match', 'pay_po_match_1', 118000, 'INR', 'upi', 'verify') AS r`
      )).rows[0].r)
      expectError(r, 'billing_settings_changed')
      expect(predicted >= 1, `predicted ${predicted}`)
      const now = await callAs(adminU, CALL('27', true))
      expect(now.affected === 4, `after the move the reader should still flag the old orders: ${JSON.stringify(now)}`)
    } finally {
      await su(`UPDATE public.platform_billing_settings SET gstin = '07ABCDE1234F1Z5', state_code = '07'`)
    }
  })

  await gatedCase('P10. the call writes nothing, and payment_history stays closed to an admin session', async () => {
    const snap = async () => (await suOne(
      `SELECT count(*)::int AS n, md5(string_agg(id::text || status || coalesce(metadata::text, ''), ',' ORDER BY id)) AS h FROM public.payment_history`
    ))
    const before = JSON.stringify(await snap())
    await callAs(adminU, CALL('27', false))
    await callAs(plainU, CALL('27', false))
    expect(before === JSON.stringify(await snap()), 'payment_history changed')
    let rows = null
    try { rows = (await asActor(adminU, () => db.query(`SELECT id FROM public.payment_history`))).rows } catch { rows = [] }
    expect(rows.length === 0, `an admin session read ${rows.length} payment_history rows directly`)
  })

  await gatedCase('P11. re-applying the migration keeps grants and behaviour (CREATE OR REPLACE)', async () => {
    await db.exec(readFileSync(join(MIGRATIONS_DIR, MIGRATION_FILE), 'utf8'))
    const row = await suOne(`SELECT has_function_privilege('anon', 'public.admin_billing_pending_orders(text, boolean)', 'EXECUTE') AS anon,
                                    has_function_privilege('authenticated', 'public.admin_billing_pending_orders(text, boolean)', 'EXECUTE') AS auth`)
    expect(row.anon === false && row.auth === true, JSON.stringify(row))
    expect((await callAs(adminU, CALL('07', true))).affected === 1, 'behaviour changed after re-apply')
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
