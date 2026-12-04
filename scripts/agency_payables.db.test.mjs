#!/usr/bin/env node
/**
 * Agency payables and driver advances (issue #71) — PGlite battery on a REAL PostgreSQL engine.
 *
 * LEVEL: SQL-level proof. It replays the whole supabase/migrations chain (including
 * 20261207020000_agency_payables.sql) and drives the RPCs the way PostgREST does per request:
 * `SET ROLE authenticated` with `request.jwt.claims` set to the caller's sub.
 *
 * Covers: finance-only RLS reads and direct-write denial; vendor save with optimistic versions;
 * bill create and payment record with idempotency keys, overpayment refusal and status transitions;
 * bill cancel only without payments; append-only ledgers and command-only mutable tables (service_role
 * included); driver advances only for an ACTIVE employment; manual recovery with over-recovery refusal;
 * advance cancel only without recoveries; cross-agency isolation; anon denial; EXECUTE grants.
 *
 * Evidence class: local DB only (PGlite, single session). Hosted PostgREST / GoTrue behaviour and
 * concurrent races are NOT covered here.
 *
 * Usage:  node scripts/agency_payables.db.test.mjs   (from the repo root)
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
const results = []

function record(name, pass, detail = '') {
  results.push({ name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}

function expect(cond, message) {
  if (!cond) throw new Error(message)
}

/** First line of an error with the harness annotation removed. */
function firstLine(error) {
  const raw = error && error.message ? error.message : String(error)
  return raw.split('\n')[0].trim()
}

/** Passes only when the promise rejects with a message containing `fragment`. */
async function expectRaises(promise, fragment) {
  try {
    await promise
  } catch (error) {
    const message = firstLine(error)
    expect(message.includes(fragment), `expected an error containing "${fragment}", got: ${JSON.stringify(message)}`)
    return message
  }
  throw new Error(`expected an error containing "${fragment}", but the statement succeeded`)
}

function expectResult(r, error) {
  expect(r && r.ok === false && r.error === error, `expected {ok:false,error:'${error}'}, got ${JSON.stringify(r).slice(0, 220)}`)
}

async function testCase(name, fn) {
  try {
    await fn()
    record(name, true)
  } catch (error) {
    record(name, false, firstLine(error).slice(0, 260))
  }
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

// ---------------------------------------------------------------------------
// Role switching (what PostgREST does per request)
// ---------------------------------------------------------------------------
let seq = 0
const uid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`
let nonce = 0
const nx = (prefix) => `${prefix}-${++nonce}`

async function actAsService() {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', '{}', false)`)
}

async function asActor(userId, fn) {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ sub: userId, role: 'authenticated' })])
  await db.exec('SET ROLE authenticated')
  try {
    return await fn()
  } finally {
    await actAsService()
  }
}

async function asAnon(fn) {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', '{}', false)`)
  await db.exec('SET ROLE anon')
  try {
    return await fn()
  } finally {
    await actAsService()
  }
}

async function asServiceRole(fn) {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', '{}', false)`)
  await db.exec('SET ROLE service_role')
  try {
    return await fn()
  } finally {
    await actAsService()
  }
}

/** Superuser statement (migration-owner equivalent). */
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
  await su(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, $3::jsonb)`, [id, email, JSON.stringify({})])
  await su(`INSERT INTO public.users (id, email) VALUES ($1, $2)`, [id, email])
  return id
}

async function createAgencyRow(userId, tag, status) {
  const id = uid()
  await su(
    `INSERT INTO public.transport_agencies (id, user_id, company_name, city, status, gstin, pan_number)
     VALUES ($1, $2, $3, 'Delhi', $4, $5, $6)`,
    [id, userId, `${tag} Transport Pvt Ltd`, status, `07ABCDE${1000 + seq}A1Z5`, `ABCDE${4000 + seq}Q`]
  )
  return id
}

async function seedStaff(agencyId, tag, scope, status = 'active') {
  const userId = await createUser(tag)
  await su(
    `INSERT INTO public.agency_memberships (id, agency_id, user_id, scope, status, revoked_at)
     VALUES ($1, $2, $3, $4, $5, $6::timestamptz)`,
    [uid(), agencyId, userId, scope, status, status === 'revoked' ? new Date().toISOString() : null]
  )
  return userId
}

async function createDriver(name) {
  const id = uid()
  await su(
    `INSERT INTO public.drivers (id, full_name, phone, vehicle_type, home_city, rating, total_trips, status, pan_number)
     VALUES ($1, $2, $3, 'tata_407', 'Pune', 4.50, 12, 'approved', 'QWERT1234Y')`,
    [id, name, `9${String(100000000 + seq).padStart(9, '0')}`]
  )
  return id
}

async function employ(agencyId, driverId, status = 'active') {
  await su(`INSERT INTO public.agency_driver_employment (agency_id, driver_id, status) VALUES ($1, $2, $3)`, [agencyId, driverId, status])
}

// Fixture handles, assigned in setupFixtures().
let ownerA, ownerB, ownerS, agencyA, agencyB, agencyS
let financeA, fleetA, dispatcherA, viewerA, revokedFinanceA, suspendedFinanceS, noAgency
let driverA1, driverA2, driverB1

async function setupFixtures() {
  ownerA = await createUser('pay-owner-a')
  agencyA = await createAgencyRow(ownerA, 'Payables A', 'approved')
  ownerB = await createUser('pay-owner-b')
  agencyB = await createAgencyRow(ownerB, 'Payables B', 'approved')
  ownerS = await createUser('pay-owner-s')
  agencyS = await createAgencyRow(ownerS, 'Payables S', 'suspended')

  financeA = await seedStaff(agencyA, 'pay-finance-a', 'finance')
  fleetA = await seedStaff(agencyA, 'pay-fleet-a', 'fleet_manager')
  dispatcherA = await seedStaff(agencyA, 'pay-dispatcher-a', 'dispatcher')
  viewerA = await seedStaff(agencyA, 'pay-viewer-a', 'viewer')
  revokedFinanceA = await seedStaff(agencyA, 'pay-revoked-a', 'finance', 'revoked')
  suspendedFinanceS = await seedStaff(agencyS, 'pay-finance-s', 'finance')
  noAgency = await createUser('pay-no-agency')

  driverA1 = await createDriver('Driver A One')
  driverA2 = await createDriver('Driver A Two')
  driverB1 = await createDriver('Driver B One')
  await employ(agencyA, driverA1, 'active')
  await employ(agencyA, driverA2, 'ended')
  await employ(agencyB, driverB1, 'active')
}

// ---------------------------------------------------------------------------
// Command wrappers
// ---------------------------------------------------------------------------
const VEN_SQL = `SELECT public.agency_vendor_save($1::uuid, $2::text, $3::text, $4::text, $5::integer) AS r`
const BILL_SQL = `SELECT public.agency_vendor_bill_create($1::uuid, $2::uuid, $3::text, $4::date, $5::bigint, $6::text, $7::text) AS r`
const BILL_CANCEL_SQL = `SELECT public.agency_vendor_bill_cancel($1::uuid) AS r`
const PAY_SQL = `SELECT public.agency_vendor_payment_record($1::uuid, $2::bigint, $3::date, $4::text, $5::text, $6::text) AS r`
const GIVE_SQL = `SELECT public.agency_driver_advance_give($1::uuid, $2::bigint, $3::date, $4::text, $5::text) AS r`
const RECOVER_SQL = `SELECT public.agency_driver_advance_recover($1::uuid, $2::bigint, $3::date, $4::text, $5::text) AS r`
const ADV_CANCEL_SQL = `SELECT public.agency_driver_advance_cancel($1::uuid) AS r`

async function command(userId, sql, params) {
  return asActor(userId, async () => parseJson((await db.query(sql, params)).rows[0].r))
}

const PAST = '2025-06-01'
const futureIso = () => new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10)

function saveVendor(userId, o = {}) {
  return command(userId, VEN_SQL, [o.id ?? null, o.name ?? nx('Vendor'), o.phone ?? null, o.notes ?? null, o.version ?? null])
}

function createBill(userId, o) {
  return command(userId, BILL_SQL, [
    o.vendor,
    o.job ?? null,
    o.billNo ?? nx('BILL'),
    o.date ?? PAST,
    o.amount ?? 500000,
    o.notes ?? null,
    o.key ?? nx('bill-key'),
  ])
}

function recordPayment(userId, o) {
  return command(userId, PAY_SQL, [o.bill, o.amount, o.paidOn ?? PAST, o.mode ?? 'bank', o.reference ?? 'UTR1', o.key ?? nx('pay-key')])
}

function giveAdvance(userId, o) {
  return command(userId, GIVE_SQL, [o.driver, o.amount ?? 200000, o.givenOn ?? PAST, o.reason ?? 'Fuel advance', o.key ?? nx('adv-key')])
}

function recoverAdvance(userId, o) {
  return command(userId, RECOVER_SQL, [o.advance, o.amount, o.on ?? PAST, o.note ?? null, o.key ?? nx('rec-key')])
}

async function countRows(sql, params = []) {
  return Number((await suOne(sql, params)).n)
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
  await db.exec(BOOTSTRAP)
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
  for (const file of files) {
    try {
      await db.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'))
    } catch (error) {
      throw new Error(`migration ${file} failed: ${firstLine(error)}`)
    }
  }
  console.log(`Applied ${files.length} migrations.`)
  await setupFixtures()

  // Shared state for the ordered flow below.
  let vendorA, vendorA2, vendorB, billFull, billPart, billCancel, billOpen
  let advOpen, advFull, advCancelled

  // -------------------------------------------------------------------------
  await testCase('P01. schema: five tables exist with RLS enabled', async () => {
    const rows = await su(
      `SELECT c.relname, c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])`,
      [['agency_vendors', 'agency_vendor_bills', 'agency_vendor_payments', 'agency_driver_advances', 'agency_driver_advance_recoveries']]
    )
    expect(rows.rows.length === 5, `expected 5 tables, found ${rows.rows.length}`)
    expect(rows.rows.every((r) => r.relrowsecurity === true), 'RLS is not enabled on every payables table')
  })

  await testCase('P02. vendor_save: create, case-insensitive duplicate refused, validation refusals', async () => {
    await gather([
      ['create', async () => {
        const r = await saveVendor(financeA, { name: 'Ramesh Trucks' })
        expect(r.ok === true && r.version === 1 && typeof r.vendor_id === 'string', `create: ${JSON.stringify(r)}`)
        vendorA = r.vendor_id
      }],
      ['duplicate', async () => expectResult(await saveVendor(financeA, { name: 'ramesh trucks' }), 'name_exists')],
      ['name required', async () => expectResult(await saveVendor(financeA, { name: '   ' }), 'name_required')],
      ['name too long', async () => expectResult(await saveVendor(financeA, { name: 'x'.repeat(121) }), 'name_too_long')],
      ['phone invalid', async () => expectResult(await saveVendor(financeA, { name: nx('Phone'), phone: 'abc' }), 'phone_invalid')],
      ['notes too long', async () => expectResult(await saveVendor(financeA, { name: nx('Notes'), notes: 'n'.repeat(301) }), 'notes_too_long')],
      ['second vendor', async () => {
        const r = await saveVendor(financeA, { name: 'Sharma Logistics', phone: '+91 98765 43210' })
        expect(r.ok === true, `second vendor: ${JSON.stringify(r)}`)
        vendorA2 = r.vendor_id
      }],
    ])
  })

  await testCase('P03. vendor_save: optimistic version, stale refused, cross-agency id not found, fleet manager refused', async () => {
    await gather([
      ['update ok', async () => {
        const r = await saveVendor(financeA, { id: vendorA, name: 'Ramesh Transport', phone: '9876543210', version: 1 })
        expect(r.ok === true && r.version === 2, `update: ${JSON.stringify(r)}`)
      }],
      ['stale version', async () => {
        const r = await saveVendor(financeA, { id: vendorA, name: 'Ramesh Transport Co', version: 1 })
        expect(r.ok === false && r.error === 'version_conflict' && r.current_version === 2, `stale: ${JSON.stringify(r)}`)
      }],
      ['rename into existing name', async () => expectResult(await saveVendor(financeA, { id: vendorA2, name: 'ramesh transport', version: 1 }), 'name_exists')],
      ['other agency vendor', async () => {
        const r = await saveVendor(ownerB, { id: vendorA, name: 'Hijack', version: 2 })
        expectResult(r, 'vendor_not_found')
      }],
      ['fleet manager refused', async () => {
        const r = await saveVendor(fleetA, { name: nx('Fleet Vendor') })
        expectResult(r, 'forbidden_scope')
      }],
    ])
    vendorB = (await saveVendor(ownerB, { name: 'Other Agency Vendor' })).vendor_id
  })

  await testCase('P04. bill_create: ok, same-key replay returns the same bill, same key with new payload refused', async () => {
    const key = 'bill-replay-key'
    const first = await createBill(financeA, { vendor: vendorA, billNo: 'INV-001', amount: 500000, key })
    expect(first.ok === true && first.replay === false, `first: ${JSON.stringify(first)}`)
    billFull = first.bill_id
    const again = await createBill(financeA, { vendor: vendorA, billNo: 'INV-001', amount: 500000, key })
    expect(again.ok === true && again.replay === true && again.bill_id === billFull, `replay: ${JSON.stringify(again)}`)
    expectResult(await createBill(financeA, { vendor: vendorA, billNo: 'INV-001', amount: 600000, key }), 'idempotency_key_reused')
    expect((await countRows(`SELECT count(*)::int AS n FROM public.agency_vendor_bills WHERE agency_id = $1`, [agencyA])) === 1, 'replay created a second bill')
    billPart = (await createBill(financeA, { vendor: vendorA, billNo: 'INV-002', amount: 300000 })).bill_id
    billCancel = (await createBill(financeA, { vendor: vendorA, billNo: 'INV-003', amount: 100000 })).bill_id
    billOpen = (await createBill(financeA, { vendor: vendorA2, billNo: 'INV-900', amount: 200000 })).bill_id
  })

  await testCase('P05. bill_create refusals: duplicate bill number, foreign vendor, bad amount, dates, job, scope', async () => {
    await gather([
      ['duplicate bill no', async () => expectResult(await createBill(financeA, { vendor: vendorA, billNo: 'inv-001' }), 'bill_no_exists')],
      ['foreign vendor', async () => expectResult(await createBill(financeA, { vendor: vendorB, billNo: nx('X') }), 'vendor_not_found')],
      ['bill no required', async () => expectResult(await createBill(financeA, { vendor: vendorA, billNo: '  ' }), 'bill_no_required')],
      ['amount zero', async () => expectResult(await createBill(financeA, { vendor: vendorA, amount: 0 }), 'invalid_amount')],
      ['amount above cap', async () => expectResult(await createBill(financeA, { vendor: vendorA, amount: 10000000001 }), 'invalid_amount')],
      ['future date', async () => expectResult(await createBill(financeA, { vendor: vendorA, date: futureIso() }), 'future_date')],
      ['too old', async () => expectResult(await createBill(financeA, { vendor: vendorA, date: '2015-01-01' }), 'date_too_old')],
      ['unknown job', async () => expectResult(await createBill(financeA, { vendor: vendorA, job: uid() }), 'job_not_found')],
      ['dispatcher refused', async () => expectResult(await createBill(dispatcherA, { vendor: vendorA }), 'forbidden_scope')],
      ['viewer refused', async () => expectResult(await createBill(viewerA, { vendor: vendorA }), 'forbidden_scope')],
    ])
  })

  await testCase('P06. payment_record: partial, then exact settlement moves status open -> part_paid -> paid', async () => {
    const part = await recordPayment(financeA, { bill: billPart, amount: 120000, key: 'pay-part-1' })
    expect(part.ok === true && part.bill_status === 'part_paid' && part.balance_paise === 180000, `partial: ${JSON.stringify(part)}`)
    const rest = await recordPayment(financeA, { bill: billPart, amount: 180000, key: 'pay-part-2' })
    expect(rest.ok === true && rest.bill_status === 'paid' && rest.balance_paise === 0, `settle: ${JSON.stringify(rest)}`)
    const row = await suOne(`SELECT status, paid_paise, amount_paise FROM public.agency_vendor_bills WHERE id = $1`, [billPart])
    expect(row.status === 'paid' && Number(row.paid_paise) === 300000, `stored state: ${JSON.stringify(row)}`)
  })

  await testCase('P07. payment_record: overpayment refused with outstanding amount; paid bill refuses further money', async () => {
    const over = await recordPayment(financeA, { bill: billFull, amount: 600000, key: 'pay-over-1' })
    expect(over.ok === false && over.error === 'overpayment' && over.outstanding_paise === 500000, `overpay: ${JSON.stringify(over)}`)
    const exact = await recordPayment(financeA, { bill: billFull, amount: 500000, key: 'pay-full-1' })
    expect(exact.ok === true && exact.bill_status === 'paid', `exact: ${JSON.stringify(exact)}`)
    const after = await recordPayment(financeA, { bill: billFull, amount: 1, key: 'pay-after-1' })
    expect(after.ok === false && after.error === 'overpayment' && after.outstanding_paise === 0, `after paid: ${JSON.stringify(after)}`)
  })

  await testCase('P08. payment_record: same key replays without a second payment; key reuse, mode, cancelled bill refused', async () => {
    const first = await recordPayment(financeA, { bill: billOpen, amount: 50000, key: 'pay-replay-1', mode: 'upi', reference: 'UPI-7' })
    expect(first.ok === true && first.replay === false, `first: ${JSON.stringify(first)}`)
    const again = await recordPayment(financeA, { bill: billOpen, amount: 50000, key: 'pay-replay-1', mode: 'upi', reference: 'UPI-7' })
    expect(again.ok === true && again.replay === true && again.payment_id === first.payment_id, `replay: ${JSON.stringify(again)}`)
    expectResult(await recordPayment(financeA, { bill: billOpen, amount: 70000, key: 'pay-replay-1', mode: 'upi', reference: 'UPI-7' }), 'idempotency_key_reused')
    expect((await countRows(`SELECT count(*)::int AS n FROM public.agency_vendor_payments WHERE bill_id = $1`, [billOpen])) === 1, 'replay wrote a second payment')
    expectResult(await recordPayment(financeA, { bill: billOpen, amount: 1000, key: 'pay-mode-1', mode: 'cheque' }), 'invalid_mode')
    expectResult(await recordPayment(financeA, { bill: billOpen, amount: 1000, key: 'pay-ref-1', reference: 'r'.repeat(101) }), 'reference_too_long')
    expectResult(await recordPayment(financeA, { bill: billOpen, amount: 1000, key: 'pay-date-1', paidOn: futureIso() }), 'future_date')
    expectResult(await recordPayment(financeA, { bill: uid(), amount: 1000, key: 'pay-none-1' }), 'bill_not_found')
    // billCancel is cancelled below, then must refuse payments.
    const cancel = await command(financeA, BILL_CANCEL_SQL, [billCancel])
    expect(cancel.ok === true && cancel.status === 'cancelled', `cancel for refusal: ${JSON.stringify(cancel)}`)
    expectResult(await recordPayment(financeA, { bill: billCancel, amount: 1000, key: 'pay-cancelled-1' }), 'bill_cancelled')
  })

  await testCase('P09. bill_cancel: refused once paid; fresh bill cancels; repeat is an ok replay', async () => {
    const refused = await command(financeA, BILL_CANCEL_SQL, [billPart])
    expectResult(refused, 'bill_has_payments')
    const partial = await command(financeA, BILL_CANCEL_SQL, [billOpen])
    expectResult(partial, 'bill_has_payments')
    const fresh = (await createBill(financeA, { vendor: vendorA, billNo: 'INV-CANCEL-ME', amount: 10000 })).bill_id
    const cancelled = await command(financeA, BILL_CANCEL_SQL, [fresh])
    expect(cancelled.ok === true && cancelled.replay === false, `cancel: ${JSON.stringify(cancelled)}`)
    const repeat = await command(financeA, BILL_CANCEL_SQL, [fresh])
    expect(repeat.ok === true && repeat.replay === true, `repeat: ${JSON.stringify(repeat)}`)
    expectResult(await command(dispatcherA, BILL_CANCEL_SQL, [fresh]), 'forbidden_scope')
  })

  await testCase('P10. ledgers are append-only: UPDATE, DELETE and TRUNCATE refused for superuser and service_role', async () => {
    const payment = (await suOne(`SELECT id FROM public.agency_vendor_payments WHERE bill_id = $1 LIMIT 1`, [billPart])).id
    await gather([
      ['superuser update payment', () => expectRaises(su(`UPDATE public.agency_vendor_payments SET amount_paise = 1 WHERE id = $1`, [payment]), 'append-only')],
      ['superuser delete payment', () => expectRaises(su(`DELETE FROM public.agency_vendor_payments WHERE id = $1`, [payment]), 'append-only')],
      ['superuser truncate payments', () => expectRaises(su(`TRUNCATE public.agency_vendor_payments`), 'append-only')],
      ['service_role update payment', () => asServiceRole(() => expectRaises(db.query(`UPDATE public.agency_vendor_payments SET reference = 'x' WHERE id = $1`, [payment]), 'append-only'))],
    ])
  })

  await testCase('P11. mutable tables change only through commands: direct writes refused for finance and service_role', async () => {
    await gather([
      ['finance insert vendor', () => asActor(financeA, () => expectRaises(db.query(`INSERT INTO public.agency_vendors (agency_id, name) VALUES ($1, 'Direct')`, [agencyA]), 'permission denied'))],
      ['finance update bill', () => asActor(financeA, () => expectRaises(db.query(`UPDATE public.agency_vendor_bills SET status = 'paid'`), 'permission denied'))],
      ['finance delete advance', () => asActor(financeA, () => expectRaises(db.query(`DELETE FROM public.agency_driver_advances`), 'permission denied'))],
      ['finance insert payment', () => asActor(financeA, () => expectRaises(db.query(`INSERT INTO public.agency_vendor_payments (agency_id, bill_id, amount_paise, paid_on, mode, idempotency_key) VALUES ($1, $2, 1, '2025-06-01', 'cash', 'raw')`, [agencyA, billFull]), 'permission denied'))],
      ['service_role update bill', () => asServiceRole(() => expectRaises(db.query(`UPDATE public.agency_vendor_bills SET notes = 'x'`), 'changes only through commands'))],
      ['service_role update vendor', () => asServiceRole(() => expectRaises(db.query(`UPDATE public.agency_vendors SET notes = 'x'`), 'changes only through commands'))],
    ])
  })

  await testCase('P12. RLS: finance of the agency reads its rows; other scopes, other agency, revoked, suspended and no-agency read zero', async () => {
    const countVendors = async (userId) =>
      asActor(userId, async () => (await db.query(`SELECT count(*)::int AS n FROM public.agency_vendors`)).rows[0].n)
    const countBills = async (userId) =>
      asActor(userId, async () => (await db.query(`SELECT count(*)::int AS n FROM public.agency_vendor_bills`)).rows[0].n)
    const checks = [
      ['finance sees vendors', async () => expect((await countVendors(financeA)) >= 2, 'finance A sees fewer than two vendors')],
      ['owner sees own vendors', async () => expect((await countVendors(ownerA)) >= 2, 'owner A sees fewer than two vendors')],
      ['owner B sees none of A', async () => expect((await countVendors(ownerB)) === 1, `owner B sees ${await countVendors(ownerB)} vendors, expected only own`)],
      ['fleet manager zero', async () => expect((await countVendors(fleetA)) === 0, 'fleet manager read vendors')],
      ['dispatcher zero', async () => expect((await countBills(dispatcherA)) === 0, 'dispatcher read bills')],
      ['viewer zero', async () => expect((await countBills(viewerA)) === 0, 'viewer read bills')],
      ['revoked finance zero', async () => expect((await countVendors(revokedFinanceA)) === 0, 'revoked member read vendors')],
      ['suspended staff zero', async () => expect((await countVendors(suspendedFinanceS)) === 0, 'suspended agency staff read vendors')],
      ['no agency zero', async () => expect((await countBills(noAgency)) === 0, 'user with no agency read bills')],
    ]
    await gather(checks)
    const anonRows = await asAnon(async () => {
      try {
        return (await db.query(`SELECT count(*)::int AS n FROM public.agency_vendor_bills`)).rows[0].n
      } catch (error) {
        return firstLine(error)
      }
    })
    expect(anonRows === 0 || /permission denied/i.test(String(anonRows)), `anon read bills: ${anonRows}`)
  })

  await testCase('P13. cross-agency isolation: other owner cannot pay, cancel or recover what agency A owns', async () => {
    const advance = await giveAdvance(financeA, { driver: driverA1, amount: 90000, key: 'adv-iso-1' })
    expect(advance.ok === true, `setup advance: ${JSON.stringify(advance)}`)
    await gather([
      ['pay A bill', async () => expectResult(await recordPayment(ownerB, { bill: billFull, amount: 1, key: 'iso-pay' }), 'bill_not_found')],
      ['cancel A bill', async () => expectResult(await command(ownerB, BILL_CANCEL_SQL, [billPart]), 'bill_not_found')],
      ['recover A advance', async () => expectResult(await recoverAdvance(ownerB, { advance: advance.advance_id, amount: 1, key: 'iso-rec' }), 'advance_not_found')],
      ['cancel A advance', async () => expectResult(await command(ownerB, ADV_CANCEL_SQL, [advance.advance_id]), 'advance_not_found')],
      ['give to A driver from B', async () => expectResult(await giveAdvance(ownerB, { driver: driverA1, key: 'iso-give' }), 'driver_not_employed')],
    ])
    advOpen = advance.advance_id
  })

  await testCase('P14. driver advance give: active employment only, validation, replay, key reuse, scope', async () => {
    const ok = await giveAdvance(financeA, { driver: driverA1, amount: 150000, key: 'adv-give-1' })
    expect(ok.ok === true && ok.replay === false, `give: ${JSON.stringify(ok)}`)
    const again = await giveAdvance(financeA, { driver: driverA1, amount: 150000, key: 'adv-give-1' })
    expect(again.ok === true && again.replay === true && again.advance_id === ok.advance_id, `replay: ${JSON.stringify(again)}`)
    expectResult(await giveAdvance(financeA, { driver: driverA1, amount: 160000, key: 'adv-give-1' }), 'idempotency_key_reused')
    expectResult(await giveAdvance(financeA, { driver: driverA2, key: 'adv-ended-1' }), 'driver_not_employed')
    expectResult(await giveAdvance(financeA, { driver: uid(), key: 'adv-none-1' }), 'driver_not_employed')
    expectResult(await giveAdvance(financeA, { driver: driverA1, amount: 0, key: 'adv-zero-1' }), 'invalid_amount')
    expectResult(await giveAdvance(financeA, { driver: driverA1, givenOn: futureIso(), key: 'adv-future-1' }), 'future_date')
    expectResult(await giveAdvance(fleetA, { driver: driverA1, key: 'adv-fleet-1' }), 'forbidden_scope')
    advFull = ok.advance_id
  })

  await testCase('P15. advance recovery: partial stays open, over-recovery refused, exact closes, replay does not double-count', async () => {
    const part = await recoverAdvance(financeA, { advance: advFull, amount: 50000, key: 'rec-part-1' })
    expect(part.ok === true && part.advance_status === 'open' && part.outstanding_paise === 100000, `partial: ${JSON.stringify(part)}`)
    const replay = await recoverAdvance(financeA, { advance: advFull, amount: 50000, key: 'rec-part-1' })
    expect(replay.ok === true && replay.replay === true && replay.recovery_id === part.recovery_id, `replay: ${JSON.stringify(replay)}`)
    const over = await recoverAdvance(financeA, { advance: advFull, amount: 100001, key: 'rec-over-1' })
    expect(over.ok === false && over.error === 'over_recovery' && over.outstanding_paise === 100000, `over: ${JSON.stringify(over)}`)
    const exact = await recoverAdvance(financeA, { advance: advFull, amount: 100000, key: 'rec-exact-1' })
    expect(exact.ok === true && exact.advance_status === 'recovered' && exact.outstanding_paise === 0, `exact: ${JSON.stringify(exact)}`)
    const row = await suOne(`SELECT status, recovered_paise FROM public.agency_driver_advances WHERE id = $1`, [advFull])
    expect(row.status === 'recovered' && Number(row.recovered_paise) === 150000, `stored: ${JSON.stringify(row)}`)
    expect((await countRows(`SELECT count(*)::int AS n FROM public.agency_driver_advance_recoveries WHERE advance_id = $1`, [advFull])) === 2, 'replay wrote a recovery')
    expectResult(await recoverAdvance(financeA, { advance: advFull, amount: 1, key: 'rec-settled-1' }), 'over_recovery')
  })

  await testCase('P16. advance cancel: refused after any recovery; fresh advance cancels; repeat is ok; cancelled advance refuses recovery', async () => {
    expectResult(await command(financeA, ADV_CANCEL_SQL, [advFull]), 'advance_has_recoveries')
    const fresh = await giveAdvance(financeA, { driver: driverA1, amount: 40000, key: 'adv-cancel-me' })
    const cancelled = await command(financeA, ADV_CANCEL_SQL, [fresh.advance_id])
    expect(cancelled.ok === true && cancelled.replay === false && cancelled.status === 'cancelled', `cancel: ${JSON.stringify(cancelled)}`)
    const repeat = await command(financeA, ADV_CANCEL_SQL, [fresh.advance_id])
    expect(repeat.ok === true && repeat.replay === true, `repeat: ${JSON.stringify(repeat)}`)
    expectResult(await recoverAdvance(financeA, { advance: fresh.advance_id, amount: 1000, key: 'rec-after-cancel' }), 'advance_cancelled')
    advCancelled = fresh.advance_id
    const open = await giveAdvance(financeA, { driver: driverA1, amount: 30000, key: 'adv-open-2' })
    advOpen = open.advance_id
  })

  await testCase('P17. ledger tables reject direct edits from superuser and service_role; recovery guard covers both tables', async () => {
    const recovery = (await suOne(`SELECT id FROM public.agency_driver_advance_recoveries WHERE advance_id = $1 LIMIT 1`, [advFull])).id
    await gather([
      ['superuser update recovery', () => expectRaises(su(`UPDATE public.agency_driver_advance_recoveries SET amount_paise = 1 WHERE id = $1`, [recovery]), 'append-only')],
      ['superuser delete recovery', () => expectRaises(su(`DELETE FROM public.agency_driver_advance_recoveries WHERE id = $1`, [recovery]), 'append-only')],
      ['service_role truncate recoveries', () => asServiceRole(() => expectRaises(db.query(`TRUNCATE public.agency_driver_advance_recoveries`), 'append-only'))],
      ['service_role update advance', () => asServiceRole(() => expectRaises(db.query(`UPDATE public.agency_driver_advances SET reason = 'x'`), 'changes only through commands'))],
    ])
  })

  await testCase('P18. anon is denied every payables command and holds no table DML', async () => {
    const commands = [
      ['agency_vendor_save', `SELECT public.agency_vendor_save(NULL, 'Anon', NULL, NULL, NULL)`],
      ['agency_vendor_bill_cancel', `SELECT public.agency_vendor_bill_cancel('${billPart}'::uuid)`],
      ['agency_driver_advance_give', `SELECT public.agency_driver_advance_give('${driverA1}'::uuid, 1000, '2025-06-01', NULL, 'anon-key')`],
    ]
    await gather(
      commands.map(([name, sql]) => [name, () => asAnon(() => expectRaises(db.query(sql), 'permission denied'))])
    )
    const privileges = await suOne(
      `SELECT has_table_privilege('anon', 'public.agency_vendor_bills', 'SELECT') AS anon_select,
              has_table_privilege('authenticated', 'public.agency_vendor_bills', 'INSERT') AS auth_insert,
              has_table_privilege('authenticated', 'public.agency_vendor_bills', 'UPDATE') AS auth_update,
              has_table_privilege('authenticated', 'public.agency_vendor_bills', 'SELECT') AS auth_select`
    )
    expect(privileges.anon_select === false && privileges.auth_insert === false && privileges.auth_update === false && privileges.auth_select === true, `table grants: ${JSON.stringify(privileges)}`)
  })

  await testCase('P19. EXECUTE grants: authenticated and service_role only for the seven commands', async () => {
    const fns = [
      'public.agency_vendor_save(uuid, text, text, text, integer)',
      'public.agency_vendor_bill_create(uuid, uuid, text, date, bigint, text, text)',
      'public.agency_vendor_bill_cancel(uuid)',
      'public.agency_vendor_payment_record(uuid, bigint, date, text, text, text)',
      'public.agency_driver_advance_give(uuid, bigint, date, text, text)',
      'public.agency_driver_advance_recover(uuid, bigint, date, text, text)',
      'public.agency_driver_advance_cancel(uuid)',
    ]
    const failures = []
    for (const fn of fns) {
      const p = await suOne(
        `SELECT has_function_privilege('anon', $1, 'EXECUTE') AS anon_ok,
                has_function_privilege('authenticated', $1, 'EXECUTE') AS auth_ok,
                has_function_privilege('service_role', $1, 'EXECUTE') AS svc_ok`,
        [fn]
      )
      if (p.anon_ok !== false || p.auth_ok !== true || p.svc_ok !== true) failures.push(`${fn}: ${JSON.stringify(p)}`)
    }
    expect(failures.length === 0, failures.join(' ; '))
  })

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
