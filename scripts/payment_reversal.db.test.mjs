#!/usr/bin/env node
/**
 * MONEY-4: reversing a wrongly recorded invoice receipt, vendor payment or driver advance recovery
 * (supabase/migrations/20261212021000_payment_reversals.sql). PGlite battery on a REAL PostgreSQL engine.
 *
 * Contract under test (all three ledgers):
 *   - A finance-only command adds an append-only contra row (negative amount, reverses_*_id = the original row,
 *     a reason, created_by). The original row is never changed or deleted.
 *   - The parent balance and status are recomputed: nothing left = issued / open, full = paid, else part paid.
 *     The invoice version goes up by one. The ledger sums still equal the parent's paid / recovered amounts.
 *   - A row can be reversed once; a contra row cannot be reversed; a blank reason is refused.
 *   - The same idempotency key replays; a reused key for a different row is refused.
 *   - Once everything is reversed, the invoice, bill or advance can be cancelled.
 *   - Other scopes, other agencies and anon are refused; direct writes are still refused.
 *
 * Evidence class: local DB only (PGlite, single session).
 *
 * Usage:  node scripts/payment_reversal.db.test.mjs   (from the repo root)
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

async function createAgencyRow(userId, tag) {
  const id = uid()
  await su(
    `INSERT INTO public.transport_agencies (id, user_id, company_name, city, status, gstin, pan_number)
     VALUES ($1, $2, $3, 'Pune', 'approved', $4, $5)`,
    [id, userId, `${tag} Transport Pvt Ltd`, `27ABCDE${1000 + seq}A1Z5`, `ABCDE${4000 + seq}Q`]
  )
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

async function createDriver(name) {
  const id = uid()
  await su(
    `INSERT INTO public.drivers (id, full_name, phone, vehicle_type, home_city, rating, total_trips, status, pan_number)
     VALUES ($1, $2, $3, 'tata_407', 'Pune', 4.50, 12, 'approved', 'QWERT1234Y')`,
    [id, name, `9${String(100000000 + seq).padStart(9, '0')}`]
  )
  await su(`INSERT INTO public.agency_driver_employment (agency_id, driver_id, status) VALUES ($1, $2, 'active')`, [agencyA, id])
  return id
}

let ownerA, agencyA, financeA, dispatcherA, ownerB, agencyB, clientA, driverA

const ISSUE_SQL = `SELECT public.agency_invoice_issue($1::uuid, $2::jsonb, $3::text, $4::text, $5::int, $6::boolean, $7::boolean, $8::text) AS r`
const PAY_SQL = `SELECT public.agency_invoice_record_payment($1::uuid, $2::bigint, $3::text, $4::text, $5::date, $6::int, $7::text, $8::bigint) AS r`
const REVERSE_SQL = `SELECT public.agency_invoice_payment_reverse($1::uuid, $2::int, $3::text, $4::text) AS r`
const CANCEL_SQL = `SELECT public.agency_invoice_cancel($1::uuid, $2::int, $3::text) AS r`
const VEN_SQL = `SELECT public.agency_vendor_save($1::uuid, $2::text, $3::text, $4::text, $5::integer) AS r`
const BILL_SQL = `SELECT public.agency_vendor_bill_create($1::uuid, $2::uuid, $3::text, $4::date, $5::bigint, $6::text, $7::text) AS r`
const BILL_CANCEL_SQL = `SELECT public.agency_vendor_bill_cancel($1::uuid) AS r`
const VPAY_SQL = `SELECT public.agency_vendor_payment_record($1::uuid, $2::bigint, $3::date, $4::text, $5::text, $6::text) AS r`
const VREV_SQL = `SELECT public.agency_vendor_payment_reverse($1::uuid, $2::text, $3::text) AS r`
const GIVE_SQL = `SELECT public.agency_driver_advance_give($1::uuid, $2::bigint, $3::date, $4::text, $5::text) AS r`
const RECOVER_SQL = `SELECT public.agency_driver_advance_recover($1::uuid, $2::bigint, $3::date, $4::text, $5::text) AS r`
const RREV_SQL = `SELECT public.agency_driver_advance_recovery_reverse($1::uuid, $2::text, $3::text) AS r`
const ADV_CANCEL_SQL = `SELECT public.agency_driver_advance_cancel($1::uuid) AS r`

async function command(userId, sql, params) {
  return asActor(userId, async () => parseJson((await db.query(sql, params)).rows[0].r))
}
const PAST = '2025-06-01'

/** An invoice of 2,36,000 paise (2,00,000 + 18% same-state GST). */
async function issue() {
  const lines = JSON.stringify([{ description: 'Freight haulage', quantity: 1, rate_paise: 200000 }])
  const r = await command(ownerA, ISSUE_SQL, [clientA, lines, '27', '27', 18, false, false, nx('iss')])
  expect(r.ok === true, `issue failed: ${JSON.stringify(r)}`)
  return r.invoice_id
}
const inv = (id) => suOne(`SELECT total_paise, paid_paise, tds_paise, status, version FROM public.agency_invoices WHERE id = $1`, [id])
const payRows = (id) => su(`SELECT * FROM public.agency_invoice_payments WHERE invoice_id = $1 ORDER BY created_at, id`, [id]).then((r) => r.rows)
async function pay(id, amount, tds = 0) {
  const v = (await inv(id)).version
  const r = await command(financeA, PAY_SQL, [id, amount, 'upi', 'UTR1', PAST, v, nx('pay'), tds])
  expect(r.ok === true, `pay failed: ${JSON.stringify(r)}`)
  const rows = await payRows(id)
  return rows[rows.length - 1].id
}
async function reverse(user, paymentId, invoiceId, reason = 'Entered twice', key = nx('rev')) {
  const v = (await inv(invoiceId)).version
  return command(user, REVERSE_SQL, [paymentId, v, reason, key])
}

async function newBill(amount = 500000) {
  const v = await command(financeA, VEN_SQL, [null, nx('Vendor'), null, null, null])
  expect(v.ok === true, JSON.stringify(v))
  const b = await command(financeA, BILL_SQL, [v.vendor_id, null, nx('BILL'), PAST, amount, null, nx('bill')])
  expect(b.ok === true, JSON.stringify(b))
  return b.bill_id
}
const bill = (id) => suOne(`SELECT amount_paise, paid_paise, status FROM public.agency_vendor_bills WHERE id = $1`, [id])
async function vpay(billId, amount) {
  const r = await command(financeA, VPAY_SQL, [billId, amount, PAST, 'bank', 'UTR', nx('vpay')])
  expect(r.ok === true, JSON.stringify(r))
  return r.payment_id
}
async function newAdvance(amount = 200000) {
  const r = await command(financeA, GIVE_SQL, [driverA, amount, PAST, 'Fuel', nx('adv')])
  expect(r.ok === true, JSON.stringify(r))
  return r.advance_id
}
const adv = (id) => suOne(`SELECT amount_paise, recovered_paise, status FROM public.agency_driver_advances WHERE id = $1`, [id])
async function recover(advId, amount) {
  const r = await command(financeA, RECOVER_SQL, [advId, amount, PAST, null, nx('rec')])
  expect(r.ok === true, JSON.stringify(r))
  return r.recovery_id
}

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

  ownerA = await createUser('rv-owner-a')
  agencyA = await createAgencyRow(ownerA, 'Rev A')
  financeA = await seedStaff(agencyA, 'rv-fin-a', 'finance')
  dispatcherA = await seedStaff(agencyA, 'rv-dis-a', 'dispatcher')
  ownerB = await createUser('rv-owner-b')
  agencyB = await createAgencyRow(ownerB, 'Rev B')
  clientA = uid()
  await su(
    `INSERT INTO public.agency_client_agreements (id, agency_id, client_name, status, idempotency_key, client_gstin)
     VALUES ($1, $2, 'Acme', 'active', $3, '27PQRST6789K1Z2')`,
    [clientA, agencyA, nx('client')]
  )
  driverA = await createDriver('Driver A')

  await testCase('R1. the migration under test exists', async () => {
    expect(files.includes('20261212021000_payment_reversals.sql'), 'migration missing')
  })

  // --- invoice receipts -----------------------------------------------------
  await testCase('R2. reversing the only receipt restores the invoice to issued, bumps the version and keeps the original row', async () => {
    const id = await issue()
    const p = await pay(id, 100000)
    const before = await inv(id)
    const r = await reverse(financeA, p, id, 'Entered on the wrong invoice')
    expect(r.ok === true && r.status === 'issued' && Number(r.paid_paise) === 0, JSON.stringify(r))
    const after = await inv(id)
    expect(after.status === 'issued' && Number(after.paid_paise) === 0 && after.version === before.version + 1, JSON.stringify(after))
    const rows = await payRows(id)
    expect(rows.length === 2, `rows ${rows.length}`)
    const orig = rows.find((x) => x.id === p)
    const contra = rows.find((x) => x.id !== p)
    expect(Number(orig.amount_paise) === 100000 && orig.reverses_payment_id === null, JSON.stringify(orig))
    expect(Number(contra.amount_paise) === -100000 && contra.reverses_payment_id === p, JSON.stringify(contra))
    expect(contra.reversal_reason === 'Entered on the wrong invoice' && contra.created_by === financeA, JSON.stringify(contra))
  })

  await testCase('R3. reversing one of two receipts on a paid invoice leaves it partly paid; TDS is reversed too', async () => {
    const id = await issue()
    await pay(id, 100000)
    const p2 = await pay(id, 100000, 36000)
    expect((await inv(id)).status === 'paid', 'setup not paid')
    const r = await reverse(financeA, p2, id)
    expect(r.ok === true, JSON.stringify(r))
    const after = await inv(id)
    expect(after.status === 'partly_paid' && Number(after.paid_paise) === 100000 && Number(after.tds_paise) === 0, JSON.stringify(after))
  })

  await testCase('R4. a receipt can be reversed once; a contra row cannot be reversed; a blank reason is refused', async () => {
    const id = await issue()
    const p = await pay(id, 50000)
    expectResult(await reverse(financeA, p, id, '   '), 'reason_required')
    expect((await reverse(financeA, p, id)).ok === true, 'first reverse')
    expectResult(await reverse(financeA, p, id), 'already_reversed')
    const contra = (await payRows(id)).find((x) => x.id !== p)
    expectResult(await reverse(financeA, contra.id, id), 'cannot_reverse_reversal')
  })

  await testCase('R5. idempotent replay answers replay; a reused key for another receipt is refused; a stale version is refused', async () => {
    const id = await issue()
    const p1 = await pay(id, 40000)
    const p2 = await pay(id, 30000)
    const v = (await inv(id)).version
    expectResult(await command(financeA, REVERSE_SQL, [p1, v - 1, 'Typo', nx('k')]), 'version_conflict')
    const key = nx('k')
    const first = await command(financeA, REVERSE_SQL, [p1, v, 'Typo', key])
    expect(first.ok === true, JSON.stringify(first))
    const again = await command(financeA, REVERSE_SQL, [p1, v, 'Typo', key])
    expect(again.ok === true && again.replay === true, JSON.stringify(again))
    expectResult(await command(financeA, REVERSE_SQL, [p2, v + 1, 'Typo', key]), 'idempotency_key_reused')
    expect((await payRows(id)).length === 3, 'a replay wrote a row')
  })

  await testCase('R6. dispatcher, another agency and anon are refused; nothing written', async () => {
    const id = await issue()
    const p = await pay(id, 10000)
    const v = (await inv(id)).version
    await expectRaises(command(dispatcherA, REVERSE_SQL, [p, v, 'x', nx('k')]), '')
    expectResult(await command(ownerB, REVERSE_SQL, [p, v, 'x', nx('k')]), 'not_found')
    await expectRaises(asAnon(() => db.query(REVERSE_SQL, [p, v, 'x', nx('k')])), 'permission denied')
    expect((await payRows(id)).length === 1, 'a refused reverse wrote a row')
  })

  await testCase('R7. after every receipt is reversed the invoice can be cancelled', async () => {
    const id = await issue()
    const p = await pay(id, 10000)
    const before = (await inv(id)).version
    expectResult(await command(financeA, CANCEL_SQL, [id, before, 'Raised in error']), 'has_payments')
    expect((await reverse(financeA, p, id)).ok === true, 'reverse')
    const c = await command(financeA, CANCEL_SQL, [id, (await inv(id)).version, 'Raised in error'])
    expect(c.ok === true && c.status === 'cancelled', JSON.stringify(c))
  })

  await testCase('R8. the ledger still refuses direct writes: no UPDATE or DELETE, and a direct contra row must match the CHECK', async () => {
    const id = await issue()
    const p = await pay(id, 10000)
    await expectRaises(su(`DELETE FROM public.agency_invoice_payments WHERE id = $1`, [p]), '')
    await expectRaises(su(`UPDATE public.agency_invoice_payments SET amount_paise = 1 WHERE id = $1`, [p]), '')
    // A negative row without a reversal link breaks the CHECK.
    await expectRaises(
      su(`INSERT INTO public.agency_invoice_payments (invoice_id, agency_id, amount_paise, method, received_on, idempotency_key)
          VALUES ($1, $2, -5, 'upi', $3, $4)`, [id, agencyA, PAST, nx('raw')]),
      'check'
    )
  })

  // --- vendor payments ------------------------------------------------------
  await testCase('R9. reversing a vendor payment restores the bill to open and keeps the original', async () => {
    const b = await newBill(500000)
    const p = await vpay(b, 500000)
    expect((await bill(b)).status === 'paid', 'setup')
    const r = await command(financeA, VREV_SQL, [p, 'Paid the wrong vendor', nx('vr')])
    expect(r.ok === true && r.bill_status === 'open' && Number(r.balance_paise) === 500000, JSON.stringify(r))
    const after = await bill(b)
    expect(after.status === 'open' && Number(after.paid_paise) === 0, JSON.stringify(after))
    const rows = (await su(`SELECT * FROM public.agency_vendor_payments WHERE bill_id = $1`, [b])).rows
    expect(rows.length === 2 && rows.some((x) => x.id === p && Number(x.amount_paise) === 500000), JSON.stringify(rows))
    const contra = rows.find((x) => x.id !== p)
    expect(Number(contra.amount_paise) === -500000 && contra.reverses_payment_id === p && contra.reversal_reason === 'Paid the wrong vendor', JSON.stringify(contra))
  })

  await testCase('R10. vendor reversal: part paid after one of two, once only, reason needed, replay, other agency refused, cancel after', async () => {
    const b = await newBill(500000)
    const p1 = await vpay(b, 200000)
    const p2 = await vpay(b, 300000)
    expectResult(await command(financeA, VREV_SQL, [p2, '', nx('vr')]), 'reason_required')
    const key = nx('vr')
    expect((await command(financeA, VREV_SQL, [p2, 'Typo', key])).ok === true, 'reverse p2')
    expect((await bill(b)).status === 'part_paid', 'part paid')
    const again = await command(financeA, VREV_SQL, [p2, 'Typo', key])
    expect(again.ok === true && again.replay === true, JSON.stringify(again))
    expectResult(await command(financeA, VREV_SQL, [p2, 'Typo', nx('vr')]), 'already_reversed')
    expectResult(await command(ownerB, VREV_SQL, [p1, 'Typo', nx('vr')]), 'payment_not_found')
    expectResult(await command(dispatcherA, VREV_SQL, [p1, 'Typo', nx('vr')]), 'forbidden_scope')
    expectResult(await command(financeA, BILL_CANCEL_SQL, [b]), 'bill_has_payments')
    expect((await command(financeA, VREV_SQL, [p1, 'Typo', nx('vr')])).ok === true, 'reverse p1')
    const c = await command(financeA, BILL_CANCEL_SQL, [b])
    expect(c.ok === true && c.status === 'cancelled', JSON.stringify(c))
  })

  // --- driver advance recoveries -------------------------------------------
  await testCase('R11. reversing a recovery reopens the advance and keeps the original; cancel after all are reversed', async () => {
    const a = await newAdvance(200000)
    const r1 = await recover(a, 200000)
    expect((await adv(a)).status === 'recovered', 'setup')
    expectResult(await command(financeA, RREV_SQL, [r1, ' ', nx('rr')]), 'reason_required')
    const r = await command(financeA, RREV_SQL, [r1, 'Recorded against the wrong driver', nx('rr')])
    expect(r.ok === true && r.advance_status === 'open' && Number(r.outstanding_paise) === 200000, JSON.stringify(r))
    const after = await adv(a)
    expect(after.status === 'open' && Number(after.recovered_paise) === 0, JSON.stringify(after))
    const rows = (await su(`SELECT * FROM public.agency_driver_advance_recoveries WHERE advance_id = $1`, [a])).rows
    const contra = rows.find((x) => x.id !== r1)
    expect(rows.length === 2 && Number(contra.amount_paise) === -200000 && contra.reverses_recovery_id === r1, JSON.stringify(rows))
    expectResult(await command(financeA, RREV_SQL, [r1, 'again', nx('rr')]), 'already_reversed')
    expectResult(await command(financeA, RREV_SQL, [contra.id, 'again', nx('rr')]), 'cannot_reverse_reversal')
    expectResult(await command(ownerB, RREV_SQL, [r1, 'x', nx('rr')]), 'recovery_not_found')
    const c = await command(financeA, ADV_CANCEL_SQL, [a])
    expect(c.ok === true && c.status === 'cancelled', JSON.stringify(c))
  })

  await testCase('R12. the three reverse commands are SECURITY DEFINER with a fixed search_path; authenticated may run them, anon may not', async () => {
    for (const name of ['agency_invoice_payment_reverse', 'agency_vendor_payment_reverse', 'agency_driver_advance_recovery_reverse']) {
      const f = await suOne(
        `SELECT p.prosecdef, p.proconfig, has_function_privilege('authenticated', p.oid, 'EXECUTE') AS a,
                has_function_privilege('anon', p.oid, 'EXECUTE') AS n
           FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace WHERE s.nspname = 'public' AND p.proname = $1`,
        [name]
      )
      expect(f && f.prosecdef === true && f.a === true && f.n === false, `${name}: ${JSON.stringify(f)}`)
      expect((f.proconfig || []).some((c) => c.startsWith('search_path=')), `${name} search_path`)
    }
  })

  const failed = results.filter((r) => !r.pass)
  console.log(`\n${results.length - failed.length}/${results.length} cases passed`)
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('FATAL', error)
  process.exit(1)
})
