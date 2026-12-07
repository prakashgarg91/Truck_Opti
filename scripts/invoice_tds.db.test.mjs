#!/usr/bin/env node
/**
 * Invoice TDS (issue #71 follow-up) — PGlite battery.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the whole supabase/migrations chain
 * (including 20261207010000_invoice_tds.sql) and drives the commands the way PostgREST does per request:
 * `SET ROLE authenticated` with `request.jwt.claims` set to the caller's sub.
 *
 * Pinned contract under test (20261207010000_invoice_tds.sql):
 *   agency_invoice_payments.tds_paise bigint NOT NULL DEFAULT 0 >= 0. amount_paise stays > 0.
 *   agency_invoices.tds_paise bigint NOT NULL DEFAULT 0 >= 0 = total TDS received. paid_paise = cash + TDS.
 *   agency_invoice_record_payment(..., p_idempotency_key, p_tds_paise bigint DEFAULT 0): one overload only.
 *     - TDS reduces the balance; cash + TDS = settlement; status 'paid' when cash + TDS = total.
 *     - refusals: invalid_tds (< 0), tds_exceeds_balance (TDS > balance), overpayment (cash + TDS > balance).
 *     - replay compares the TDS; the same key with another TDS is idempotency_key_reused.
 *     - ledger: sum(amount + tds) = paid_paise and sum(tds) = tds_paise, checked at commit.
 *
 * Evidence class: local DB only (PGlite, single session). No live database is touched.
 * Usage:  node scripts/invoice_tds.db.test.mjs   (from the repo root)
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

async function testCase(name, fn) {
  try {
    await fn()
    record(name, true)
  } catch (error) {
    const message = error && error.message ? error.message.split('\n')[0].slice(0, 240) : String(error)
    record(name, false, message)
  }
}

function parseJson(value) {
  return typeof value === 'string' ? JSON.parse(value) : value
}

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
      throw new Error(`migration ${file} failed: ${firstLine(error)}`)
    }
  }
  return files
}

// ---------------------------------------------------------------------------
// Identity and role switching (what PostgREST does per request)
// ---------------------------------------------------------------------------
let seq = 0
const uid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`
let nonce = 0
const nx = (prefix) => `${prefix}-${++nonce}`

async function actAsService() {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, ['{}'])
}

async function actAs(sub) {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ sub, role: 'authenticated' })])
  await db.exec('SET ROLE authenticated')
}

/** Runs fn as the authenticated role for `userId`, then returns to the superuser. */
async function asActor(userId, fn) {
  await actAs(userId)
  try {
    return await fn()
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

// ---------------------------------------------------------------------------
// Fixtures (superuser)
// ---------------------------------------------------------------------------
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
    [id, userId, `${tag} Transport Pvt Ltd`, `27ABCDE${1000 + seq}A1Z5`, `ABCDE${4000 + seq}Q`]
  )
  // Issuing needs a confirmed GST treatment (issue #71). forward_18_itc derives rate 18 for a registered client.
  await su(`UPDATE public.transport_agencies SET gst_treatment_confirmed_at = now(), gst_treatment = 'forward_18_itc' WHERE id = $1`, [id])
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

async function seedClient(agencyId, clientName) {
  const id = uid()
  await su(
    `INSERT INTO public.agency_client_agreements (id, agency_id, client_name, status, idempotency_key, client_gstin)
     VALUES ($1, $2, $3, 'active', $4, '27ABCDE1234F1Z5')`,
    [id, agencyId, clientName, nx('seed-client')]
  )
  return id
}

let ownerA, agencyA, clientA, financeA, dispatcherA

async function setupFixtures() {
  ownerA = await createUser('tds-owner')
  agencyA = await createAgency(ownerA, 'TDS A')
  clientA = await seedClient(agencyA, 'Acme Freight')
  financeA = await seedStaff(agencyA, 'tds-finance', 'finance')
  dispatcherA = await seedStaff(agencyA, 'tds-dispatcher', 'dispatcher')
}

// ---------------------------------------------------------------------------
// Commands (as the authenticated owner)
// ---------------------------------------------------------------------------
const ISSUE_SQL = `SELECT public.agency_invoice_issue($1::uuid, $2::jsonb, $3::text, $4::text, $5::int, $6::boolean, $7::boolean, $8::text) AS r`
// New 8-argument form (p_tds_paise trailing) and the old 7-argument form (no TDS argument at all).
const PAY_SQL = `SELECT public.agency_invoice_record_payment($1::uuid, $2::bigint, $3::text, $4::text, $5::date, $6::int, $7::text, $8::bigint) AS r`
const PAY7_SQL = `SELECT public.agency_invoice_record_payment($1::uuid, $2::bigint, $3::text, $4::text, $5::date, $6::int, $7::text) AS r`

/** Yesterday in India, so the received date can never be in the future. */
function receivedOn() {
  const ist = new Date(Date.now() + 330 * 60_000 - 86_400_000)
  return ist.toISOString().slice(0, 10)
}

/** Issues an invoice of 2,36,000 paise total (2,00,000 + 18% same-state GST = 2,36,000). */
async function issue(key) {
  const lines = JSON.stringify([{ description: 'Freight haulage', quantity: 1, rate_paise: 200000 }])
  const r = await asActor(ownerA, async () =>
    (await db.query(ISSUE_SQL, [clientA, lines, '27', '27', 18, false, false, key])).rows[0].r
  )
  const out = parseJson(r)
  expect(out.ok === true, `issue failed: ${JSON.stringify(out)}`)
  return out.invoice_id
}

async function pay(actor, invoiceId, amount, tds, version, key) {
  const args = tds === undefined
    ? [invoiceId, amount, 'upi', 'UTR-TDS', receivedOn(), version, key]
    : [invoiceId, amount, 'upi', 'UTR-TDS', receivedOn(), version, key, tds]
  const sql = tds === undefined ? PAY7_SQL : PAY_SQL
  const r = await asActor(actor, async () => (await db.query(sql, args)).rows[0].r)
  return parseJson(r)
}

async function invoiceRow(id) {
  return suOne(`SELECT total_paise, paid_paise, tds_paise, status, version FROM public.agency_invoices WHERE id = $1`, [id])
}

async function paymentCount(id) {
  return Number((await suOne(`SELECT count(*)::int AS n FROM public.agency_invoice_payments WHERE invoice_id = $1`, [id])).n)
}

// ---------------------------------------------------------------------------
// The battery
// ---------------------------------------------------------------------------
async function main() {
  await db.exec(BOOTSTRAP)
  const files = await applyMigrations()
  console.log(`migrations applied: ${files.length} (last=${files[files.length - 1]})`)
  await setupFixtures()

  const TOTAL = 236000

  await testCase('T01. both tables carry tds_paise (default 0, not null, >= 0) and the payment RPC has ONE overload with p_tds_paise last', async () => {
    const cols = (await su(
      `SELECT table_name, is_nullable, column_default FROM information_schema.columns
        WHERE table_schema = 'public' AND column_name = 'tds_paise' AND table_name IN ('agency_invoices', 'agency_invoice_payments')`
    )).rows
    expect(cols.length === 2, `expected 2 tds_paise columns, got ${cols.length}`)
    expect(cols.every((c) => c.is_nullable === 'NO' && String(c.column_default).startsWith('0')), JSON.stringify(cols))
    const overloads = (await su(
      `SELECT pg_get_function_arguments(p.oid) AS a FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = 'agency_invoice_record_payment'`
    )).rows
    expect(overloads.length === 1, `overloads: ${overloads.length}`)
    expect(/p_tds_paise bigint DEFAULT 0/.test(overloads[0].a), overloads[0].a)
  })

  await testCase('T02. old 7-argument call still works, TDS 0, paid = cash, status partly_paid', async () => {
    const inv = await issue('tds-old-1')
    const r = await pay(ownerA, inv, 50000, undefined, 1, 'tds-old-pay-1')
    expect(r.ok === true && r.paid_paise === 50000 && r.status === 'partly_paid' && r.version === 2, JSON.stringify(r))
    const row = await invoiceRow(inv)
    expect(Number(row.tds_paise) === 0 && Number(row.paid_paise) === 50000, JSON.stringify(row))
  })

  await testCase('T03. TDS reduces the balance: cash 1,00,000 + TDS 36,000 leaves 1,00,000 outstanding', async () => {
    const inv = await issue('tds-reduce-1')
    const r = await pay(ownerA, inv, 100000, 36000, 1, 'tds-reduce-pay-1')
    expect(r.ok === true && r.paid_paise === 136000 && r.status === 'partly_paid', JSON.stringify(r))
    const row = await invoiceRow(inv)
    expect(Number(row.tds_paise) === 36000, `invoice tds_paise ${row.tds_paise}`)
    expect(Number(row.total_paise) - Number(row.paid_paise) === 100000, 'outstanding is not total - cash - tds')
  })

  await testCase('T04. invoice becomes paid when cash + TDS = total (2,00,000 + 36,000)', async () => {
    const inv = await issue('tds-paid-1')
    const r = await pay(ownerA, inv, 200000, 36000, 1, 'tds-paid-pay-1')
    expect(r.ok === true && r.status === 'paid' && r.paid_paise === TOTAL, JSON.stringify(r))
    const row = await invoiceRow(inv)
    expect(row.status === 'paid' && Number(row.paid_paise) === TOTAL && Number(row.tds_paise) === 36000, JSON.stringify(row))
  })

  await testCase('T05. TDS alone never completes a payment: amount must stay above zero', async () => {
    const inv = await issue('tds-only-1')
    const r = await pay(ownerA, inv, 0, 36000, 1, 'tds-only-pay-1')
    expect(r.ok === false && r.error === 'invalid_amount', JSON.stringify(r))
    expect((await paymentCount(inv)) === 0, 'a refused payment wrote a row')
  })

  await testCase('T06. overpay with TDS refused: cash + TDS above the balance writes nothing', async () => {
    const inv = await issue('tds-over-1')
    const r = await pay(ownerA, inv, 210000, 30000, 1, 'tds-over-pay-1')
    expect(r.ok === false && r.error === 'overpayment' && r.outstanding_paise === TOTAL, JSON.stringify(r))
    const row = await invoiceRow(inv)
    expect(Number(row.paid_paise) === 0 && Number(row.version) === 1 && (await paymentCount(inv)) === 0, JSON.stringify(row))
  })

  await testCase('T07. TDS above the balance refused as tds_exceeds_balance', async () => {
    const inv = await issue('tds-exceed-1')
    const r = await pay(ownerA, inv, 1000, TOTAL + 1, 1, 'tds-exceed-pay-1')
    expect(r.ok === false && r.error === 'tds_exceeds_balance' && r.outstanding_paise === TOTAL, JSON.stringify(r))
    expect((await paymentCount(inv)) === 0, 'a refused payment wrote a row')
  })

  await testCase('T08. negative TDS refused as invalid_tds', async () => {
    const inv = await issue('tds-neg-1')
    const r = await pay(ownerA, inv, 1000, -5, 1, 'tds-neg-pay-1')
    expect(r.ok === false && r.error === 'invalid_tds', JSON.stringify(r))
  })

  await testCase('T09. overpay bound includes earlier TDS: after 1,00,000 + 36,000, another 1,00,001 is refused', async () => {
    const inv = await issue('tds-bound-1')
    const first = await pay(ownerA, inv, 100000, 36000, 1, 'tds-bound-pay-1')
    expect(first.ok === true, JSON.stringify(first))
    const r = await pay(ownerA, inv, 100001, 0, 2, 'tds-bound-pay-2')
    expect(r.ok === false && r.error === 'overpayment' && r.outstanding_paise === 100000, JSON.stringify(r))
    const exact = await pay(ownerA, inv, 100000, 0, 2, 'tds-bound-pay-3')
    expect(exact.ok === true && exact.status === 'paid', JSON.stringify(exact))
  })

  await testCase('T10. idempotent replay with TDS: same key and payload answers replay, no second row, no change', async () => {
    const inv = await issue('tds-replay-1')
    const first = await pay(ownerA, inv, 100000, 36000, 1, 'tds-replay-key-1')
    expect(first.ok === true && first.replay !== true, JSON.stringify(first))
    const again = await pay(ownerA, inv, 100000, 36000, 1, 'tds-replay-key-1')
    expect(again.ok === true && again.replay === true && again.paid_paise === 136000, JSON.stringify(again))
    expect((await paymentCount(inv)) === 1, 'replay wrote a second payment row')
    const row = await invoiceRow(inv)
    expect(Number(row.paid_paise) === 136000 && Number(row.tds_paise) === 36000 && Number(row.version) === 2, JSON.stringify(row))
  })

  await testCase('T11. the same key with a different TDS is idempotency_key_reused', async () => {
    const inv = await issue('tds-reuse-1')
    const first = await pay(ownerA, inv, 100000, 36000, 1, 'tds-reuse-key-1')
    expect(first.ok === true, JSON.stringify(first))
    const other = await pay(ownerA, inv, 100000, 0, 2, 'tds-reuse-key-1')
    expect(other.ok === false && other.error === 'idempotency_key_reused', JSON.stringify(other))
    expect((await paymentCount(inv)) === 1, 'a reused key wrote a row')
  })

  await testCase('T12. a stale version is refused with TDS as well', async () => {
    const inv = await issue('tds-version-1')
    const r = await pay(ownerA, inv, 100000, 36000, 9, 'tds-version-pay-1')
    expect(r.ok === false && r.error === 'version_conflict' && r.current_version === 1, JSON.stringify(r))
  })

  await testCase('T13. ledger holds: sum(cash + tds) = paid_paise and sum(tds) = tds_paise after a mixed history', async () => {
    const inv = await issue('tds-ledger-1')
    await pay(ownerA, inv, 50000, 10000, 1, 'tds-ledger-pay-1')
    await pay(ownerA, inv, 30000, 0, 2, 'tds-ledger-pay-2')
    const sums = await suOne(
      `SELECT coalesce(sum(amount_paise + tds_paise), 0)::bigint AS settled, coalesce(sum(tds_paise), 0)::bigint AS tds
         FROM public.agency_invoice_payments WHERE invoice_id = $1`, [inv]
    )
    const row = await invoiceRow(inv)
    expect(Number(sums.settled) === Number(row.paid_paise) && Number(row.paid_paise) === 90000, `settled ${sums.settled} paid ${row.paid_paise}`)
    expect(Number(sums.tds) === Number(row.tds_paise) && Number(row.tds_paise) === 10000, `tds ${sums.tds} vs ${row.tds_paise}`)
  })

  await testCase('T14. a direct write that breaks the TDS ledger is refused at commit', async () => {
    const inv = await issue('tds-tamper-1')
    expect((await pay(ownerA, inv, 50000, 0, 1, 'tds-tamper-pay-1')).ok === true, 'setup payment failed')
    let refused = false
    try {
      await su(`UPDATE public.agency_invoices SET tds_paise = 500 WHERE id = $1`, [inv])
    } catch (error) {
      refused = /ledger mismatch/i.test(firstLine(error))
    }
    expect(refused, 'a TDS value with no matching payment row was accepted')
  })

  await testCase('T15. the TDS column cannot exceed the settled amount (CHECK tds <= paid)', async () => {
    const inv = await issue('tds-check-1')
    let refused = false
    try {
      await su(`UPDATE public.agency_invoices SET tds_paise = 1 WHERE id = $1`, [inv])
    } catch (error) {
      refused = /agency_invoices_tds_le_paid|check/i.test(firstLine(error))
    }
    expect(refused, 'tds above paid was accepted')
  })

  await testCase('T16. grants unchanged: authenticated executes the payment RPC, anon and PUBLIC do not', async () => {
    const row = await suOne(
      `SELECT has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth,
              has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
              (SELECT count(*)::int FROM aclexplode(p.proacl) a WHERE a.grantee = 0) AS pub,
              p.prosecdef AS sd
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = 'agency_invoice_record_payment'`
    )
    expect(row.auth === true && row.anon === false && Number(row.pub) === 0 && row.sd === true, JSON.stringify(row))
  })

  await testCase('T17. dispatcher is still refused with forbidden_scope and writes nothing', async () => {
    const inv = await issue('tds-scope-1')
    let message = null
    try {
      await asActor(dispatcherA, async () => db.query(PAY_SQL, [inv, 1000, 'upi', 'x', receivedOn(), 1, 'tds-scope-pay-1', 0]))
    } catch (error) {
      message = firstLine(error)
    }
    expect(message !== null && /forbidden_scope|access scope/i.test(message), `dispatcher result: ${message}`)
    expect((await paymentCount(inv)) === 0, 'a refused dispatcher wrote a row')
  })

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
  console.error('FAIL: harness error:', firstLine(error))
  ok = false
}
process.exit(ok ? 0 : 1)
