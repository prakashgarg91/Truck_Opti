#!/usr/bin/env node
/**
 * Truck profitability report (issue #71) — PGlite battery on a REAL PostgreSQL engine.
 *
 * LEVEL: SQL-level proof of public.agency_truck_profitability(date, date). It replays the whole
 * supabase/migrations chain (including 20261208020000_truck_profitability.sql) and calls the function the way
 * PostgREST does: `SET ROLE authenticated` with `request.jwt.claims` set to the caller's sub.
 *
 * Fixtures are inserted as superuser with session_replication_role = replica so that the upstream chain
 * (shipments, drivers, client agreements, order batches) does not have to be built row by row; every
 * unique key and NOT NULL constraint still applies. The function under test is not bypassed.
 *
 * Covers: invoice split across two trucks (line-count weights, rounding to the paise), unlinked and
 * cancelled invoices, truck and null-truck expenses, fuel from expenses only with the fuel-log overlap
 * warning, tyre cost on the fit date and the 'not recorded' gap, closed payroll trip pay per job and base
 * pay as agency level, open period gap, vendor bills with and without a job, cash collected as information,
 * the margin arithmetic, scope denial (dispatcher, viewer, anon), the range rules and EXECUTE grants.
 *
 * Evidence class: local DB only (PGlite, single session). Hosted PostgREST behaviour is NOT covered.
 *
 * Usage:  node scripts/truck_profitability.db.test.mjs   (from the repo root)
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

function firstLine(error) {
  const raw = error && error.message ? error.message : String(error)
  return raw.split('\n')[0].trim()
}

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

async function testCase(name, fn) {
  try {
    await fn()
    record(name, true)
  } catch (error) {
    record(name, false, firstLine(error).slice(0, 260))
  }
}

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

// ---------------------------------------------------------------------------
// Role switching (what PostgREST does per request)
// ---------------------------------------------------------------------------
let seq = 0
const uid = () => `00000000-0000-4000-9000-${String(++seq).padStart(12, '0')}`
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

async function su(sql, params = []) {
  await actAsService()
  return db.query(sql, params)
}

async function suOne(sql, params = []) {
  return (await su(sql, params)).rows[0]
}

/** Superuser insert with FK triggers relaxed for the upstream chain (see header). */
async function raw(sql, params = []) {
  await actAsService()
  await db.exec('SET session_replication_role = replica')
  try {
    return await db.query(sql, params)
  } catch (error) {
    throw new Error(`fixture insert failed (${firstLine(error)}): ${sql.replace(/\s+/g, ' ').slice(0, 120)}`)
  } finally {
    await db.exec('SET session_replication_role = origin')
  }
}

// ---------------------------------------------------------------------------
// Fixtures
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

async function seedStaff(agencyId, tag, scope) {
  const userId = await createUser(tag)
  await su(
    `INSERT INTO public.agency_memberships (id, agency_id, user_id, scope, status, revoked_at)
     VALUES ($1, $2, $3, $4, 'active', NULL)`,
    [uid(), agencyId, userId, scope]
  )
  return userId
}

const FROM = '2026-11-01'
const TO = '2026-11-30'
const ts = (d) => `${d} 10:00:00+05:30`

let ownerA, agencyA, dispatcherA, viewerA, noAgency
let truck1, truck2, truck3
let consignmentLinked, consignmentCancelled
let invSplit, invUnlinked, invCancelled, invOutOfRange, invSplitId
let jobT1, jobT2
let driverId
let periodClosed, periodOpen

async function setupFixtures() {
  ownerA = await createUser('ptr-owner')
  agencyA = await createAgencyRow(ownerA, 'Profit A', 'approved')
  dispatcherA = await seedStaff(agencyA, 'ptr-dispatcher', 'dispatcher')
  viewerA = await seedStaff(agencyA, 'ptr-viewer', 'viewer')
  noAgency = await createUser('ptr-no-agency')

  truck1 = uid()
  truck2 = uid()
  truck3 = uid()
  await raw(
    `INSERT INTO public.agency_trucks (id, agency_id, vehicle_type, rc_number) VALUES
       ($1, $4, 'eicher_14ft', 'TN-PTR-01'),
       ($2, $4, 'tata_407', 'TN-PTR-02'),
       ($3, $4, 'tata_407', 'TN-PTR-03')`,
    [truck1, truck2, truck3, agencyA]
  )

  // Orders: one consignment with three order lines (two on truck1, one on truck2); one cancelled-invoice consignment.
  const orderId = uid()
  const orderId2 = uid()
  const lines = [uid(), uid(), uid()]
  const agreementId = uid()
  await raw(
    `INSERT INTO public.agency_orders (id, agency_id, agreement_id, client_order_ref, status) VALUES ($1, $3, $4, 'ORD-1', 'planned'), ($2, $3, $4, 'ORD-2', 'planned')`,
    [orderId, orderId2, agencyA, agreementId]
  )
  for (let i = 0; i < 3; i++) {
    await raw(
      `INSERT INTO public.agency_order_lines (id, agency_id, order_id, line_no, sku, quantity, unit)
       VALUES ($1, $2, $3, $4, $5, 10, 'piece')`,
      [lines[i], agencyA, orderId, i + 1, `SKU-${i + 1}`]
    )
  }
  consignmentLinked = uid()
  consignmentCancelled = uid()
  await raw(
    `INSERT INTO public.agency_consignments (id, agency_id, order_id, gr_number, qr_token, idempotency_key) VALUES
       ($1, $3, $4, 'GR-PTR-1', 'qr1', 'gr-1'), ($2, $3, $5, 'GR-PTR-2', 'qr2', 'gr-2')`,
    [consignmentLinked, consignmentCancelled, agencyA, orderId, orderId2]
  )

  // Approved load plan: load L1 on truck1 carries lines 0 and 1; load L2 on truck2 carries line 2.
  const plan = uid()
  const load1 = uid()
  const load2 = uid()
  await raw(
    `INSERT INTO public.agency_load_plans (id, agency_id, name, status, idempotency_key, approved_at) VALUES ($1, $2, 'Plan PTR', 'approved', 'plan-ptr', now())`,
    [plan, agencyA]
  )
  await raw(
    `INSERT INTO public.agency_load_plan_loads (id, plan_id, agency_id, truck_id, total_kg, utilization_pct) VALUES
       ($1, $3, $4, $5, 100, 10), ($2, $3, $4, $6, 50, 5)`,
    [load1, load2, plan, agencyA, truck1, truck2]
  )
  await raw(
    `INSERT INTO public.agency_load_plan_lines (id, load_id, plan_id, agency_id, order_line_id, quantity) VALUES
       ($1, $4, $6, $7, $8, 10), ($2, $4, $6, $7, $9, 10), ($3, $5, $6, $7, $10, 10)`,
    [uid(), uid(), uid(), load1, load2, plan, agencyA, lines[0], lines[1], lines[2]]
  )

  // Jobs (one per load) with their truck, distance and completion inside the range.
  jobT1 = uid()
  jobT2 = uid()
  await raw(
    `INSERT INTO public.agency_jobs (id, agency_id, shipment_id, truck_id, status, distance_km, weight_kg, completed_at) VALUES
       ($1, $3, $5, $4, 'delivered', 100, 2000, $6::timestamptz),
       ($2, $3, $7, $8, 'delivered', 50, 400, $9::timestamptz)`,
    [jobT1, jobT2, agencyA, truck1, uid(), ts('2026-11-10'), uid(), truck2, ts('2026-11-12')]
  )
  await raw(
    `INSERT INTO public.agency_load_plan_jobs (load_id, plan_id, agency_id, agency_job_id, shipment_id) VALUES
       ($1, $3, $4, $5, $6), ($2, $3, $4, $7, $8)`,
    [load1, load2, plan, agencyA, jobT1, uid(), jobT2, uid()]
  )

  // Invoices: split invoice (linked), unlinked, cancelled (linked to a truck, must be excluded), out of range.
  const client = uid()
  invSplit = uid()
  invUnlinked = uid()
  invCancelled = uid()
  invOutOfRange = uid()
  const inv = (id, number, subtotal, status, paid, consignment, createdAt) =>
    raw(
      `INSERT INTO public.agency_invoices (id, agency_id, client_id, invoice_number, status, supplier_state_code, place_of_supply_state_code,
         gst_rate_pct, subtotal_paise, cgst_paise, sgst_paise, igst_paise, round_off_paise, total_paise, paid_paise, version,
         idempotency_key, consignment_id, created_at, cancelled_at)
       VALUES ($1, $2, $3, $4, $5, '27', '27', 0, $6, 0, 0, 0, 0, $6, $7, 1, $8, $9, $10::timestamptz,
         CASE WHEN $5 = 'cancelled' THEN now() ELSE NULL END)`,
      [id, agencyA, client, number, status, subtotal, paid, nx('inv-key'), consignment, createdAt]
    )
  await inv(invSplit, 'INV/PTR/1', 1000000, 'partly_paid', 300000, consignmentLinked, ts('2026-11-15'))
  await inv(invUnlinked, 'INV/PTR/2', 200000, 'issued', 0, null, ts('2026-11-16'))
  await inv(invCancelled, 'INV/PTR/3', 500000, 'cancelled', 0, consignmentCancelled, ts('2026-11-17'))
  await inv(invOutOfRange, 'INV/PTR/4', 700000, 'issued', 0, null, ts('2025-01-05'))
  invSplitId = invSplit

  // Expenses: truck rows, null-truck rows, and one out of range.
  const exp = (truck, category, amount, on) =>
    raw(
      `INSERT INTO public.agency_expenses (agency_id, truck_id, category, amount_paise, spent_on, idempotency_key) VALUES ($1, $2, $3, $4, $5, $6)`,
      [agencyA, truck, category, amount, on, nx('exp')]
    )
  await exp(truck1, 'fuel', 50000, '2026-11-05')
  await exp(truck1, 'toll', 10000, '2026-11-06')
  await exp(truck2, 'maintenance', 30000, '2026-11-07')
  await exp(null, 'insurance', 99000, '2026-11-08')
  await exp(truck1, 'fuel', 70000, '2025-01-05')

  // Fuel log on truck1 inside the range: fuel expense exists too, so the overlap warning must fire.
  await raw(
    `INSERT INTO public.agency_fuel_logs (agency_id, truck_id, filled_on, litres, price_per_litre, total_amount, odometer_km, idempotency_key)
     VALUES ($1, $2, '2026-11-05', 100, 100, 10000, 1000, 'fuel-log-1')`,
    [agencyA, truck1]
  )

  // Tyres: X (cost 4500.00 rupees) fitted to truck2 on the fit date; Y (cost 0) fitted to truck1 (not recorded).
  const tyreX = uid()
  const tyreY = uid()
  await raw(
    `INSERT INTO public.agency_tyres (id, agency_id, serial_no, brand, size, purchase_date, cost, status, truck_id, position, idempotency_key)
     VALUES ($1, $3, 'SN-X', 'Apollo', '10R20', '2026-10-01', 4500.00, 'fitted', $4, 'FL', 'ty-x'),
            ($2, $3, 'SN-Y', 'Apollo', '10R20', '2026-10-01', 0, 'fitted', $5, 'FR', 'ty-y')`,
    [tyreX, tyreY, agencyA, truck2, truck1]
  )
  await raw(
    `INSERT INTO public.agency_tyre_events (agency_id, tyre_id, truck_id, event, position, odometer_km, event_on, idempotency_key)
     VALUES ($1, $2, $3, 'fit', 'FL', 1000, '2026-11-03', 'ev-x'), ($1, $4, $5, 'fit', 'FR', 1000, '2026-11-04', 'ev-y')`,
    [agencyA, tyreX, truck2, tyreY, truck1]
  )

  // Driver payroll: closed period (period_end in range) with per-km 1000 paise and per-tonne 500 paise.
  driverId = uid()
  periodClosed = uid()
  periodOpen = uid()
  await raw(
    `INSERT INTO public.agency_payroll_periods (id, agency_id, period_start, period_end, status, closed_at, idempotency_key, close_idempotency_key)
     VALUES ($1, $3, '2026-11-01', '2026-11-30', 'closed', now(), 'per-c', 'close-c'),
            ($2, $3, '2026-11-20', '2026-12-20', 'open', NULL, 'per-o', NULL)`,
    [periodClosed, periodOpen, agencyA]
  )
  const line = uid()
  await raw(
    `INSERT INTO public.agency_payroll_lines (id, period_id, agency_id, driver_id, base_paise, trips_paise, advances_paise, deductions_paise,
       net_paise, shortfall_paise, trip_count, per_km_paise, per_tonne_paise)
     VALUES ($1, $2, $3, $4, 300000, 151000, 0, 0, 451000, 0, 2, 1000, 500)`,
    [line, periodClosed, agencyA, driverId]
  )
  await raw(
    `INSERT INTO public.agency_payroll_line_jobs (agency_id, period_id, line_id, driver_id, job_id, distance_km, weight_kg, completed_at) VALUES
       ($1, $2, $3, $4, $5, 100, 2000, $6::timestamptz),
       ($1, $2, $3, $4, $7, 50, 400, $8::timestamptz)`,
    [agencyA, periodClosed, line, driverId, jobT1, ts('2026-11-10'), jobT2, ts('2026-11-12')]
  )

  // Vendors and bills: one bill on jobT1 (counts), one with no job (agency level), one cancelled on jobT1 (excluded).
  const vendor = uid()
  await raw(`INSERT INTO public.agency_vendors (id, agency_id, name) VALUES ($1, $2, 'Hired Owner')`, [vendor, agencyA])
  const bill = (no, job, amount, status, key) =>
    raw(
      `INSERT INTO public.agency_vendor_bills (agency_id, vendor_id, job_id, bill_no, bill_date, amount_paise, paid_paise, status, idempotency_key)
       VALUES ($1, $2, $3, $4, '2026-11-11', $5, 0, $6, $7)`,
      [agencyA, vendor, job, no, amount, status, key]
    )
  await bill('VB-1', jobT1, 40000, 'open', 'vb-1')
  await bill('VB-2', null, 25000, 'open', 'vb-2')
  await bill('VB-3', jobT1, 60000, 'cancelled', 'vb-3')

  // Cash collected inside the range (information only).
  await raw(
    `INSERT INTO public.agency_invoice_payments (invoice_id, agency_id, amount_paise, method, received_on, idempotency_key)
     VALUES ($1, $2, 300000, 'bank', '2026-11-20', 'pay-1')`,
    [invSplit, agencyA]
  )
}

// ---------------------------------------------------------------------------
// Calls
// ---------------------------------------------------------------------------
async function report(userId, from, to) {
  return asActor(userId, async () => {
    const row = (await db.query(`SELECT public.agency_truck_profitability($1::date, $2::date) AS r`, [from, to])).rows[0]
    return typeof row.r === 'string' ? JSON.parse(row.r) : row.r
  })
}

const truckRow = (r, rc) => r.trucks.find((t) => t.rc_number === rc)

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

  let r = null
  await testCase('TP01. owner gets the report with every truck of the agency (idle truck included)', async () => {
    r = await report(ownerA, FROM, TO)
    expect(r.ok === true, `ok missing: ${JSON.stringify(r).slice(0, 200)}`)
    expect(r.trucks.length === 3, `expected 3 trucks, got ${r.trucks.length}`)
    const idle = truckRow(r, 'TN-PTR-03')
    expect(idle && idle.revenue_paise === 0 && idle.direct_cost_paise === 0 && idle.margin_paise === 0, 'idle truck row should be zero')
  })

  await testCase('TP02. invoice split across two trucks by load-line count, remainder to the largest share', async () => {
    // 1,000,000 paise over weights 2 (truck1) and 1 (truck2): floor 666666 and 333333, remainder 1 to truck1.
    const t1 = truckRow(r, 'TN-PTR-01')
    const t2 = truckRow(r, 'TN-PTR-02')
    expect(t1.revenue_paise === 666667, `truck1 revenue ${t1.revenue_paise}`)
    expect(t2.revenue_paise === 333333, `truck2 revenue ${t2.revenue_paise}`)
    expect(t1.revenue_paise + t2.revenue_paise === 1000000, 'split must sum to the invoice subtotal')
  })

  await testCase('TP03. unlinked invoice goes to Unattributed, never dropped; cancelled and out-of-range excluded', async () => {
    expect(r.unattributed.revenue_paise === 200000, `unattributed ${r.unattributed.revenue_paise}`)
    expect(r.unattributed.invoice_count === 1, `unattributed count ${r.unattributed.invoice_count}`)
    expect(r.totals.truck_revenue_paise === 1000000, `truck revenue total ${r.totals.truck_revenue_paise}`)
    expect(r.totals.revenue_paise === 1200000, `revenue total ${r.totals.revenue_paise}`)
  })

  await testCase('TP04. direct truck costs: expenses by category, fuel from expenses only, null truck at agency level', async () => {
    const t1 = truckRow(r, 'TN-PTR-01')
    const t2 = truckRow(r, 'TN-PTR-02')
    expect(t1.costs.fuel_paise === 50000, `truck1 fuel ${t1.costs.fuel_paise} (the out-of-range 70000 must be excluded)`)
    expect(t1.costs.toll_paise === 10000, `truck1 toll ${t1.costs.toll_paise}`)
    expect(t2.costs.maintenance_paise === 30000, `truck2 maintenance ${t2.costs.maintenance_paise}`)
    expect(r.agency_level.expense_by_category.insurance === 99000, `agency insurance ${r.agency_level.expense_by_category.insurance}`)
    expect(r.agency_level.expenses_paise === 99000, `agency expenses ${r.agency_level.expenses_paise}`)
  })

  await testCase('TP05. fuel-log overlap warning fires and fuel-log amounts are not added to cost', async () => {
    const t1 = truckRow(r, 'TN-PTR-01')
    expect(t1.fuel_overlap === true, 'truck1 has fuel logs and fuel expenses in range')
    expect(t1.costs.fuel_paise === 50000, 'fuel log total (10000) must not be added')
    expect(r.gaps.fuel_overlap_trucks === 1, `fuel overlap gap ${r.gaps.fuel_overlap_trucks}`)
  })

  await testCase('TP06. tyre cost on the fit date for the fitted truck; zero cost is reported as not recorded', async () => {
    const t2 = truckRow(r, 'TN-PTR-02')
    const t1 = truckRow(r, 'TN-PTR-01')
    expect(t2.costs.tyre_paise === 450000, `truck2 tyre ${t2.costs.tyre_paise}`)
    expect(t1.costs.tyre_paise === 0, `truck1 tyre ${t1.costs.tyre_paise}`)
    expect(r.gaps.tyre_cost_not_recorded === 1, `tyre gap ${r.gaps.tyre_cost_not_recorded}`)
  })

  await testCase('TP07. closed payroll trip pay per job on the job truck (payroll formula); base pay is agency level', async () => {
    const t1 = truckRow(r, 'TN-PTR-01')
    const t2 = truckRow(r, 'TN-PTR-02')
    // job1: 100 km * 1000 + floor(2500/1000)=2 * 500 = 101000; job2: 50 km * 1000 + floor(900/1000)=0 = 50000.
    expect(t1.costs.driver_trip_pay_paise === 101000, `truck1 trip pay ${t1.costs.driver_trip_pay_paise}`)
    expect(t2.costs.driver_trip_pay_paise === 50000, `truck2 trip pay ${t2.costs.driver_trip_pay_paise}`)
    expect(r.agency_level.base_pay_paise === 300000, `base pay ${r.agency_level.base_pay_paise}`)
    expect(t1.costs.driver_trip_pay_paise + t2.costs.driver_trip_pay_paise === 151000, 'trip pay must equal the line trips_paise')
  })

  await testCase('TP08. open payroll period is a gap and its pay is not counted', async () => {
    expect(r.gaps.open_payroll_periods === 1, `open periods ${r.gaps.open_periods ?? r.gaps.open_payroll_periods}`)
  })

  await testCase('TP09. vendor bills: attributed through the job; no-job bill at agency level; cancelled excluded', async () => {
    const t1 = truckRow(r, 'TN-PTR-01')
    expect(t1.costs.hired_vendor_paise === 40000, `truck1 hired vendor ${t1.costs.hired_vendor_paise}`)
    expect(r.agency_level.hired_vendor_unassigned_paise === 25000, `unassigned vendor ${r.agency_level.hired_vendor_unassigned_paise}`)
    expect(r.gaps.vendor_bills_without_job === 1, `bills without job ${r.gaps.vendor_bills_without_job}`)
  })

  await testCase('TP10. margin = revenue - direct truck cost; agency-level costs below; net margin reconciles', async () => {
    const t1 = truckRow(r, 'TN-PTR-01')
    const t2 = truckRow(r, 'TN-PTR-02')
    // truck1 direct: 50000 + 10000 + 0 + 101000 + 40000 = 201000 ; margin 666667 - 201000 = 465667
    expect(t1.direct_cost_paise === 201000, `truck1 direct ${t1.direct_cost_paise}`)
    expect(t1.margin_paise === 465667, `truck1 margin ${t1.margin_paise}`)
    // truck2 direct: 30000 + 450000 + 50000 = 530000 ; margin 333333 - 530000 = -196667
    expect(t2.direct_cost_paise === 530000, `truck2 direct ${t2.direct_cost_paise}`)
    expect(t2.margin_paise === -196667, `truck2 margin ${t2.margin_paise}`)
    // agency level: 99000 + 300000 + 0 + 25000 = 424000 ; net = 465667 - 196667 + 200000 - 424000 = 45000
    expect(r.agency_level.total_paise === 424000, `agency total ${r.agency_level.total_paise}`)
    expect(r.totals.net_margin_paise === 45000, `net margin ${r.totals.net_margin_paise}`)
  })

  await testCase('TP11. distance per truck from delivered jobs in range; per-km input available', async () => {
    expect(truckRow(r, 'TN-PTR-01').distance_km === 100, `truck1 km ${truckRow(r, 'TN-PTR-01').distance_km}`)
    expect(truckRow(r, 'TN-PTR-03').distance_km === null, 'idle truck has no distance')
  })

  await testCase('TP12. cash collected is information only and gaps count uncollected invoices', async () => {
    expect(r.totals.cash_collected_paise === 300000, `cash ${r.totals.cash_collected_paise}`)
    expect(r.gaps.invoices_uncollected === 2, `uncollected count ${r.gaps.invoices_uncollected}`)
    expect(r.gaps.uncollected_paise === 900000, `uncollected paise ${r.gaps.uncollected_paise}`)
    expect(r.gaps.invoices_unattributed === 1, `unattributed gap ${r.gaps.invoices_unattributed}`)
    expect(r.gaps.expenses_without_truck === 1, `expenses without truck ${r.gaps.expenses_without_truck}`)
  })

  await testCase('TP13. dispatcher is refused by the finance scope', async () => {
    await expectRaises(report(dispatcherA, FROM, TO), 'Your access scope does not allow this action.')
  })

  await testCase('TP14. viewer is refused by the finance scope', async () => {
    await expectRaises(report(viewerA, FROM, TO), 'Your access scope does not allow this action.')
  })

  await testCase('TP15. a user with no agency gets no report', async () => {
    await expectRaises(report(noAgency, FROM, TO), 'No agency profile found for this account.')
  })

  await testCase('TP16. anonymous callers have no EXECUTE', async () => {
    let denied = false
    try {
      await asAnon(() => db.query(`SELECT public.agency_truck_profitability($1::date, $2::date)`, [FROM, TO]))
    } catch (error) {
      denied = /permission denied/i.test(firstLine(error))
    }
    expect(denied, 'anon must be refused with permission denied')
  })

  await testCase('TP17. range rules: inverted range refused, 366 inclusive days allowed, 367 inclusive refused', async () => {
    const inverted = await report(ownerA, TO, FROM)
    expect(inverted.error === 'invalid_range', `inverted range: ${JSON.stringify(inverted)}`)
    // 2025-01-01 .. 2026-01-01 is 366 inclusive days (365 days apart): allowed.
    const ok366 = await report(ownerA, '2025-01-01', '2026-01-01')
    expect(ok366.ok === true, `366-day inclusive span should pass: ${JSON.stringify(ok366).slice(0, 120)}`)
    // 2025-01-01 .. 2026-01-02 is 367 inclusive days: refused.
    const tooLong = await report(ownerA, '2025-01-01', '2026-01-02')
    expect(tooLong.error === 'range_too_large', `367-day inclusive span: ${JSON.stringify(tooLong)}`)
  })

  await testCase('TP18. EXECUTE grants: authenticated and service_role only', async () => {
    const p = await suOne(
      `SELECT has_function_privilege('anon', 'public.agency_truck_profitability(date, date)', 'EXECUTE') AS anon_ok,
              has_function_privilege('authenticated', 'public.agency_truck_profitability(date, date)', 'EXECUTE') AS auth_ok,
              has_function_privilege('service_role', 'public.agency_truck_profitability(date, date)', 'EXECUTE') AS svc_ok,
              has_function_privilege('public', 'public.agency_truck_profitability(date, date)', 'EXECUTE') AS public_ok`
    )
    expect(p.anon_ok === false && p.public_ok === false, `anon/public must not execute: ${JSON.stringify(p)}`)
    expect(p.auth_ok === true && p.svc_ok === true, `authenticated and service_role must execute: ${JSON.stringify(p)}`)
  })

  await testCase('TP19. the function is read-only (STABLE) and pins search_path', async () => {
    const p = await suOne(
      `SELECT p.provolatile, p.prosecdef, p.proconfig
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.proname = 'agency_truck_profitability'`
    )
    expect(p.provolatile === 's', `volatility ${p.provolatile}`)
    expect(p.prosecdef === true, 'must be SECURITY DEFINER')
    expect(JSON.stringify(p.proconfig).includes('search_path'), 'search_path must be pinned')
  })

  const passed = results.filter((x) => x.pass).length
  const failed = results.filter((x) => !x.pass)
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
