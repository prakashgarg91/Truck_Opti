#!/usr/bin/env node
/**
 * #70 to-pay / COD: freight terms, COD collections and deposits (record-only ledger) — PGlite battery.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the full supabase/migrations
 * chain (including 20261208030000_cod_collections.sql) and calls the RPCs the way PostgREST does per request:
 * `SET ROLE authenticated` / `SET ROLE anon` with `request.jwt.claims`.
 *
 * Contract under test:
 *   - agency_consignments.freight_terms (default 'paid') and cod_amount_paise (default 0, >= 0).
 *   - agency_consignment_set_freight_terms: dispatcher and fleet manager; finance and viewer refused; a stale version
 *     is refused; an invalid terms value or a negative amount is refused; editable while created or picked_up and
 *     refused (terms_locked) once picked up or later.
 *   - agency_consignment_collection_record: refused before delivery (not_delivered); over-collection beyond
 *     cod_amount_paise is refused (over_collection); exact collection is accepted; idempotent by key (replay);
 *     a reused key with a different request is refused; viewer refused; dispatcher, fleet manager and finance allowed.
 *   - agency_collection_deposit: finance only; the collections must sum exactly to deposited_paise; a collection
 *     can be deposited once; a replay with the same key and set answers the same deposit; another agency's
 *     collections are not found.
 *   - agency_collection_reconciliation: finance only; per consignment expected, collected (not yet deposited),
 *     deposited and variance = expected - collected - deposited.
 *   - RLS: dispatcher, fleet manager and finance SELECT; viewer sees no rows; no client may INSERT, UPDATE or DELETE
 *     directly.
 *   - Append-only: UPDATE of an amount, DELETE, and a second deposit link are refused; the one allowed change is
 *     linking an un-deposited collection to a deposit.
 *   - Cross-agency isolation for every command and read.
 *   - Public tracking output never carries freight terms or COD.
 *
 * Evidence class: local DB only (PGlite, single session). No hosted PostgREST behaviour.
 *
 * Usage:  node scripts/cod_collections.db.test.mjs   (from the repo root)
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

async function testCase(name, fn) {
  try {
    await fn()
    record(name, true)
  } catch (error) {
    record(name, false, firstLine(error))
  } finally {
    await db.exec('RESET ROLE')
  }
}

async function expectRaises(promise, expected) {
  try {
    await promise
  } catch (error) {
    const message = firstLine(error)
    expect(message.includes(expected), `expected error containing "${expected}", got: ${JSON.stringify(message)}`)
    return
  }
  throw new Error(`expected the call to raise "${expected}", but it succeeded`)
}

let seq = 0
let nonce = 0
const uid = () => `00000000-0000-4000-9000-${String(++seq).padStart(12, '0')}`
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
  await db.query(`SELECT set_config('request.jwt.claims', '{}', false)`)
}

/** Runs one statement as the authenticated role for userId, then returns to superuser. */
async function asUser(userId, sql, params = []) {
  await actAs(userId)
  try {
    return await db.query(sql, params)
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

/** Superuser statement (service-role equivalent). */
async function su(sql, params = []) {
  await actAsService()
  return db.query(sql, params)
}

async function suOne(sql, params = []) {
  return (await su(sql, params)).rows[0]
}

async function createUser(tag) {
  const id = uid()
  const email = `${tag}-${seq}@example.com`
  await su(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, '{}'::jsonb)`, [id, email])
  await su(`INSERT INTO public.users (id, email) VALUES ($1, $2)`, [id, email])
  return id
}

async function createAgency(ownerId, tag) {
  const id = uid()
  await su(
    `INSERT INTO public.transport_agencies (id, user_id, company_name, city, status, gstin, pan_number)
     VALUES ($1, $2, $3, 'Delhi', 'approved', $4, $5)`,
    [id, ownerId, `${tag} Transport Pvt Ltd`, `07ABCDE${1000 + seq}A1Z5`, `ABCDE${4000 + seq}Q`]
  )
  return id
}

async function seedStaff(agencyId, tag, scope) {
  const userId = await createUser(tag)
  await su(`INSERT INTO public.agency_memberships (id, agency_id, user_id, scope, status) VALUES ($1, $2, $3, $4, 'active')`, [
    uid(),
    agencyId,
    userId,
    scope,
  ])
  return userId
}

async function seedAgreement(agencyId, clientName) {
  const id = uid()
  await su(
    `INSERT INTO public.agency_client_agreements (id, agency_id, client_name, status, idempotency_key)
     VALUES ($1, $2, $3, 'active', $4)`,
    [id, agencyId, clientName, nx('seed-agr')]
  )
  return id
}

async function seedSite(agencyId, agreementId, siteKind, label) {
  const id = uid()
  await su(
    `INSERT INTO public.agency_client_sites
       (id, agency_id, agreement_id, site_kind, label, address_line, city, state, pincode, status, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, '1 Test Road', 'Pune', 'Maharashtra', '411001', 'active', $6)`,
    [id, agencyId, agreementId, siteKind, label, nx('seed-site')]
  )
  return id
}

/** One batch and one draft order with two lines on the given site (superuser seed). */
async function seedOrder(agencyId, agreementId, siteId) {
  const batchId = uid()
  const orderId = uid()
  await su(
    `INSERT INTO public.agency_order_batches (id, agency_id, agreement_id, file_hash, row_count, created_by, idempotency_key)
     VALUES ($1, $2, $3, $4, 2, NULL, $5)`,
    [batchId, agencyId, agreementId, nx('seed-hash'), nx('seed-batch-key')]
  )
  await su(
    `INSERT INTO public.agency_orders (id, agency_id, agreement_id, batch_id, client_order_ref, status, version)
     VALUES ($1, $2, $3, $4, $5, 'draft', 1)`,
    [orderId, agencyId, agreementId, batchId, nx('seed-ref')]
  )
  for (const lineNo of [1, 2]) {
    await su(
      `INSERT INTO public.agency_order_lines
         (id, agency_id, order_id, line_no, sku, quantity, unit, pickup_site_id, drop_site_id)
       VALUES ($1, $2, $3, $4, 'SKU-SEED', 5, 'kg', $5, $5)`,
      [uid(), agencyId, orderId, lineNo, siteId]
    )
  }
  return orderId
}

const CREATE = `SELECT public.agency_consignment_create($1::uuid, $2::text) AS r`
const SET_TERMS = `SELECT public.agency_consignment_set_freight_terms($1::uuid, $2::text, $3::bigint, $4::int) AS r`
const RECORD = `SELECT public.agency_consignment_collection_record($1::uuid, $2::bigint, $3::text, $4::date, $5::text, $6::text) AS r`
const DEPOSIT = `SELECT public.agency_collection_deposit($1::uuid[], $2::bigint, $3::date, $4::text, $5::text) AS r`
const RECON = `SELECT public.agency_collection_reconciliation($1::date, $2::date) AS r`
const EVENT = `SELECT public.agency_consignment_event($1::uuid, $2::text, $3::int, $4::text, $5::text) AS r`

const rpc = async (userId, sql, params) => (await asUser(userId, sql, params)).rows[0].r

async function consignmentFor(orderId) {
  return suOne(`SELECT * FROM public.agency_consignments WHERE order_id = $1`, [orderId])
}

/** A consignment on a fresh order, created by the dispatcher. */
async function newConsignment(userId, agencyId, agreementId, siteId) {
  const order = await seedOrder(agencyId, agreementId, siteId)
  const c = await rpc(userId, CREATE, [order, nx('k-create')])
  expect(c.ok === true, `create ${JSON.stringify(c)}`)
  return { order, id: c.consignment_id, version: c.version }
}

/** Drives a consignment to delivered through the event trail (the dispatcher's real path). */
async function deliver(userId, cid, version) {
  let v = version
  for (const event of ['pickup_scanned', 'transit_started', 'delivery_scanned']) {
    const r = await rpc(userId, EVENT, [cid, event, v, nx('k-ev'), null])
    expect(r.ok === true, `${event} ${JSON.stringify(r)}`)
    v = r.version
  }
  return v
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
let ownerA, agencyA, agrA, siteA, dispatcherA, fleetA, financeA, viewerA
let ownerB, agencyB, agrB, siteB, dispatcherB, financeB
let cod  // the main COD consignment, delivered, with a COD of 1000.00 rupees (100000 paise)
let todayRange

async function setupFixtures() {
  ownerA = await createUser('cod-owner-a')
  agencyA = await createAgency(ownerA, 'COD A')
  agrA = await seedAgreement(agencyA, 'Acme Cement')
  await seedSite(agencyA, agrA, 'bill_to', 'Head Office')
  siteA = await seedSite(agencyA, agrA, 'ship_to', 'Pune Depot')
  dispatcherA = await seedStaff(agencyA, 'cod-dispatcher-a', 'dispatcher')
  fleetA = await seedStaff(agencyA, 'cod-fleet-a', 'fleet_manager')
  financeA = await seedStaff(agencyA, 'cod-finance-a', 'finance')
  viewerA = await seedStaff(agencyA, 'cod-viewer-a', 'viewer')

  ownerB = await createUser('cod-owner-b')
  agencyB = await createAgency(ownerB, 'COD B')
  agrB = await seedAgreement(agencyB, 'Beta Logistics')
  await seedSite(agencyB, agrB, 'bill_to', 'Head Office')
  siteB = await seedSite(agencyB, agrB, 'ship_to', 'Pune Depot')
  dispatcherB = await seedStaff(agencyB, 'cod-dispatcher-b', 'dispatcher')
  financeB = await seedStaff(agencyB, 'cod-finance-b', 'finance')

  const r = await suOne(
    `SELECT ((now() AT TIME ZONE 'Asia/Kolkata')::date - 1)::text AS f, ((now() AT TIME ZONE 'Asia/Kolkata')::date)::text AS d, ((now() AT TIME ZONE 'Asia/Kolkata')::date + 1)::text AS t`
  )
  todayRange = { from: r.f, d: r.d, to: r.t }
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
  console.log(`migrations applied: ${files.length} (last=${files[files.length - 1]})`)
  await setupFixtures()

  await testCase('COD01. freight_terms defaults to paid and cod_amount_paise to 0; a new consignment carries both', async () => {
    const cols = (
      await su(
        `SELECT column_name, column_default, is_nullable FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'agency_consignments' AND column_name IN ('freight_terms', 'cod_amount_paise')`
      )
    ).rows
    expect(cols.length === 2, `expected 2 columns, found ${cols.length}`)
    const order = await seedOrder(agencyA, agrA, siteA)
    const c = await rpc(dispatcherA, CREATE, [order, nx('k-default')])
    expect(c.ok === true, `create ${JSON.stringify(c)}`)
    const row = await consignmentFor(order)
    expect(row.freight_terms === 'paid' && String(row.cod_amount_paise) === '0', `defaults ${JSON.stringify(row)}`)
    await expectRaises(
      su(`UPDATE public.agency_consignments SET cod_amount_paise = -1 WHERE id = $1`, [row.id]),
      'check'
    )
    await expectRaises(
      su(`UPDATE public.agency_consignments SET freight_terms = 'prepaid' WHERE id = $1`, [row.id]),
      'check'
    )
  })

  await testCase('COD02. set_freight_terms: dispatcher and fleet manager set terms and COD with the version lock; invalid values and stale versions refused', async () => {
    const { id, version } = await newConsignment(dispatcherA, agencyA, agrA, siteA)
    const bad = await rpc(dispatcherA, SET_TERMS, [id, 'prepaid', 0, version])
    expect(bad.ok === false && bad.error === 'invalid_terms', `invalid terms ${JSON.stringify(bad)}`)
    const neg = await rpc(dispatcherA, SET_TERMS, [id, 'to_pay', -5, version])
    expect(neg.ok === false && neg.error === 'invalid_amount', `negative ${JSON.stringify(neg)}`)
    const stale = await rpc(dispatcherA, SET_TERMS, [id, 'to_pay', 50000, version + 9])
    expect(stale.ok === false && stale.error === 'version_conflict', `stale ${JSON.stringify(stale)}`)
    const fin = await rpc(financeA, SET_TERMS, [id, 'to_pay', 50000, version])
    expect(fin.ok === false && fin.error === 'forbidden_scope', `finance ${JSON.stringify(fin)}`)
    const view = await rpc(viewerA, SET_TERMS, [id, 'to_pay', 50000, version])
    expect(view.ok === false && view.error === 'forbidden_scope', `viewer ${JSON.stringify(view)}`)
    const unchanged = await suOne(`SELECT freight_terms, cod_amount_paise, version FROM public.agency_consignments WHERE id = $1`, [id])
    expect(unchanged.freight_terms === 'paid' && String(unchanged.cod_amount_paise) === '0' && unchanged.version === version, 'refused edits changed the row')

    const ok = await rpc(dispatcherA, SET_TERMS, [id, 'to_pay', 50000, version])
    expect(ok.ok === true && ok.version === version + 1 && ok.freight_terms === 'to_pay', `set ${JSON.stringify(ok)}`)
    const fleet = await rpc(fleetA, SET_TERMS, [id, 'to_pay', 75000, ok.version])
    expect(fleet.ok === true && fleet.version === version + 2 && String(fleet.cod_amount_paise) === '75000', `fleet ${JSON.stringify(fleet)}`)
    const row = await suOne(`SELECT freight_terms, cod_amount_paise FROM public.agency_consignments WHERE id = $1`, [id])
    expect(row.freight_terms === 'to_pay' && String(row.cod_amount_paise) === '75000', `stored ${JSON.stringify(row)}`)
  })

  await testCase('COD03. terms stay editable while picked up and are frozen from in_transit (terms_locked); the row keeps its values', async () => {
    const { id, version } = await newConsignment(dispatcherA, agencyA, agrA, siteA)
    const set = await rpc(dispatcherA, SET_TERMS, [id, 'to_pay', 20000, version])
    expect(set.ok === true, `set ${JSON.stringify(set)}`)
    const picked = await rpc(dispatcherA, EVENT, [id, 'pickup_scanned', set.version, nx('k-pick'), null])
    expect(picked.ok === true, `pickup ${JSON.stringify(picked)}`)
    const stillOpen = await rpc(dispatcherA, SET_TERMS, [id, 'to_pay', 21000, picked.version])
    expect(stillOpen.ok === true, `picked_up should stay editable ${JSON.stringify(stillOpen)}`)
    const moving = await rpc(dispatcherA, EVENT, [id, 'transit_started', stillOpen.version, nx('k-transit'), null])
    expect(moving.ok === true, `transit ${JSON.stringify(moving)}`)
    const late = await rpc(dispatcherA, SET_TERMS, [id, 'tbb', 1, moving.version])
    expect(late.ok === false && late.error === 'terms_locked', `locked ${JSON.stringify(late)}`)
    const row = await suOne(`SELECT freight_terms, cod_amount_paise FROM public.agency_consignments WHERE id = $1`, [id])
    expect(row.freight_terms === 'to_pay' && String(row.cod_amount_paise) === '21000', `changed ${JSON.stringify(row)}`)
  })

  await testCase('COD04. a collection before delivery is refused (not_delivered) and nothing is written', async () => {
    const { id, version } = await newConsignment(dispatcherA, agencyA, agrA, siteA)
    const set = await rpc(dispatcherA, SET_TERMS, [id, 'to_pay', 10000, version])
    expect(set.ok === true, `set ${JSON.stringify(set)}`)
    const early = await rpc(dispatcherA, RECORD, [id, 5000, 'cash', todayRange.d, null, nx('k-early')])
    expect(early.ok === false && early.error === 'not_delivered', `early ${JSON.stringify(early)}`)
    const n = await suOne(`SELECT count(*)::int AS n FROM public.agency_consignment_collections WHERE consignment_id = $1`, [id])
    expect(n.n === 0, 'an early collection was written')
  })

  // The main COD consignment, delivered, with COD of 100000 paise (Rs 1000.00).
  await testCase('COD05. a delivered consignment takes a collection; over-collection beyond COD is refused; the exact remainder is accepted', async () => {
    const { id, version } = await newConsignment(dispatcherA, agencyA, agrA, siteA)
    const set = await rpc(dispatcherA, SET_TERMS, [id, 'to_pay', 100000, version])
    expect(set.ok === true, `set ${JSON.stringify(set)}`)
    await deliver(dispatcherA, id, set.version)
    cod = { id }

    const first = await rpc(dispatcherA, RECORD, [id, 60000, 'cash', todayRange.d, 'rcpt-1', nx('k-c1')])
    expect(first.ok === true && first.collected_paise === 60000, `first ${JSON.stringify(first)}`)
    const over = await rpc(dispatcherA, RECORD, [id, 50000, 'upi', todayRange.d, null, nx('k-over')])
    expect(over.ok === false && over.error === 'over_collection', `over ${JSON.stringify(over)}`)
    expect(String(over.cod_amount_paise) === '100000' && String(over.collected_paise) === '60000', `over detail ${JSON.stringify(over)}`)
    const exact = await rpc(dispatcherA, RECORD, [id, 40000, 'upi', todayRange.d, null, nx('k-exact')])
    expect(exact.ok === true && exact.collected_paise === 100000, `exact ${JSON.stringify(exact)}`)
    const beyond = await rpc(dispatcherA, RECORD, [id, 1, 'cash', todayRange.d, null, nx('k-beyond')])
    expect(beyond.ok === false && beyond.error === 'over_collection', `beyond ${JSON.stringify(beyond)}`)
  })

  await testCase('COD06. a paid consignment (COD 0) refuses any collection; bad mode, zero amount, future date and long reference are refused', async () => {
    const { id, version } = await newConsignment(dispatcherA, agencyA, agrA, siteA)
    const d = await deliver(dispatcherA, id, version)
    const paid = await rpc(dispatcherA, RECORD, [id, 100, 'cash', todayRange.d, null, nx('k-paid')])
    expect(paid.ok === false && paid.error === 'over_collection', `paid ${JSON.stringify(paid)}`)
    // Give it COD via the terms command is locked after delivery, so assert on the COD consignment instead.
    const mode = await rpc(dispatcherA, RECORD, [cod.id, 100, 'cheque', todayRange.d, null, nx('k-mode')])
    expect(mode.ok === false && mode.error === 'invalid_mode', `mode ${JSON.stringify(mode)}`)
    const zero = await rpc(dispatcherA, RECORD, [cod.id, 0, 'cash', todayRange.d, null, nx('k-zero')])
    expect(zero.ok === false && zero.error === 'invalid_amount', `zero ${JSON.stringify(zero)}`)
    const future = await rpc(dispatcherA, RECORD, [cod.id, 100, 'cash', '2099-01-01', null, nx('k-future')])
    expect(future.ok === false && future.error === 'future_date', `future ${JSON.stringify(future)}`)
    const longRef = await rpc(dispatcherA, RECORD, [cod.id, 100, 'cash', todayRange.d, 'R'.repeat(81), nx('k-long')])
    expect(longRef.ok === false && longRef.error === 'reference_too_long', `ref ${JSON.stringify(longRef)}`)
    expect(d > version, 'delivery did not advance')
  })

  await testCase('COD07. collection record is idempotent by key: replay answers the same row; a reused key with a different amount is refused', async () => {
    const key = nx('k-idem')
    const first = await rpc(dispatcherA, RECORD, [cod.id, 0 + 1, 'cash', todayRange.d, null, key])
    // Cod is fully collected by COD05, so this first call is refused; use a fresh delivered consignment instead.
    expect(first.ok === false && first.error === 'over_collection', `full ${JSON.stringify(first)}`)

    const { id, version } = await newConsignment(dispatcherA, agencyA, agrA, siteA)
    const set = await rpc(dispatcherA, SET_TERMS, [id, 'to_pay', 30000, version])
    await deliver(dispatcherA, id, set.version)
    const k = nx('k-idem-2')
    const a = await rpc(dispatcherA, RECORD, [id, 10000, 'cash', todayRange.d, null, k])
    expect(a.ok === true && !a.replay, `first ${JSON.stringify(a)}`)
    const b = await rpc(dispatcherA, RECORD, [id, 10000, 'cash', todayRange.d, null, k])
    expect(b.ok === true && b.replay === true && b.collection_id === a.collection_id, `replay ${JSON.stringify(b)}`)
    const n = await suOne(`SELECT count(*)::int AS n FROM public.agency_consignment_collections WHERE consignment_id = $1`, [id])
    expect(n.n === 1, `replay wrote a second row (${n.n})`)
    const other = await rpc(dispatcherA, RECORD, [id, 20000, 'cash', todayRange.d, null, k])
    expect(other.ok === false && other.error === 'idempotency_key_reused', `reused ${JSON.stringify(other)}`)
    globalThis.idemCid = id
    globalThis.idemCollection = a.collection_id
  })

  await testCase('COD08. collection scope matrix: dispatcher, fleet manager and finance record; viewer is refused', async () => {
    const { id, version } = await newConsignment(dispatcherA, agencyA, agrA, siteA)
    const set = await rpc(dispatcherA, SET_TERMS, [id, 'to_pay', 90000, version])
    await deliver(dispatcherA, id, set.version)
    const view = await rpc(viewerA, RECORD, [id, 100, 'cash', todayRange.d, null, nx('k-view')])
    expect(view.ok === false && view.error === 'forbidden_scope', `viewer ${JSON.stringify(view)}`)
    const f = await rpc(fleetA, RECORD, [id, 10000, 'upi', todayRange.d, null, nx('k-fleet')])
    expect(f.ok === true, `fleet ${JSON.stringify(f)}`)
    const fin = await rpc(financeA, RECORD, [id, 10000, 'cash', todayRange.d, null, nx('k-finrec')])
    expect(fin.ok === true, `finance ${JSON.stringify(fin)}`)
    const d = await rpc(dispatcherA, RECORD, [id, 10000, 'cash', todayRange.d, null, nx('k-disp')])
    expect(d.ok === true, `dispatcher ${JSON.stringify(d)}`)
    globalThis.matrixCid = id
  })

  await testCase('COD09. deposit is finance only; the collections must sum exactly to the deposit', async () => {
    const cid = globalThis.matrixCid
    const ids = (await su(`SELECT array_agg(id ORDER BY created_at, id) AS ids FROM public.agency_consignment_collections WHERE consignment_id = $1`, [cid])).rows[0].ids
    const dispatch = await rpc(dispatcherA, DEPOSIT, [ids, 30000, todayRange.d, null, nx('k-dep-d')])
    expect(dispatch.ok === false && dispatch.error === 'forbidden_scope', `dispatcher ${JSON.stringify(dispatch)}`)
    const viewerDep = await rpc(viewerA, DEPOSIT, [ids, 30000, todayRange.d, null, nx('k-dep-v')])
    expect(viewerDep.ok === false && viewerDep.error === 'forbidden_scope', `viewer ${JSON.stringify(viewerDep)}`)
    const short = await rpc(financeA, DEPOSIT, [ids, 29999, todayRange.d, null, nx('k-dep-short')])
    expect(short.ok === false && short.error === 'amount_mismatch', `mismatch ${JSON.stringify(short)}`)
    const none = await rpc(financeA, DEPOSIT, [[], 30000, todayRange.d, null, nx('k-dep-none')])
    expect(none.ok === false && none.error === 'no_collections', `none ${JSON.stringify(none)}`)
    const dup = await rpc(financeA, DEPOSIT, [[ids[0], ids[0]], 20000, todayRange.d, null, nx('k-dep-dup')])
    expect(dup.ok === false && dup.error === 'duplicate_collection', `dup ${JSON.stringify(dup)}`)
    const n = await suOne(`SELECT count(*)::int AS n FROM public.agency_collection_deposits WHERE agency_id = $1`, [agencyA])
    expect(n.n === 0, `a refused deposit was written (${n.n})`)
    globalThis.matrixIds = ids
  })

  await testCase('COD10. a deposit that matches exactly links the collections; a collection is deposited once; replay answers the same deposit', async () => {
    const ids = globalThis.matrixIds
    const key = nx('k-dep-ok')
    const ok = await rpc(financeA, DEPOSIT, [ids, 30000, todayRange.d, 'BANK-REF-1', key])
    expect(ok.ok === true && ok.deposited_paise === 30000 && ok.collection_count === ids.length, `deposit ${JSON.stringify(ok)}`)
    const linked = await suOne(`SELECT count(*)::int AS n FROM public.agency_consignment_collections WHERE deposit_id = $1`, [ok.deposit_id])
    expect(linked.n === ids.length, `links ${linked.n}`)

    const again = await rpc(financeA, DEPOSIT, [ids, 30000, todayRange.d, null, nx('k-dep-again')])
    expect(again.ok === false && again.error === 'already_deposited', `again ${JSON.stringify(again)}`)
    const replay = await rpc(financeA, DEPOSIT, [ids, 30000, todayRange.d, null, key])
    expect(replay.ok === true && replay.replay === true && replay.deposit_id === ok.deposit_id, `replay ${JSON.stringify(replay)}`)
    const reused = await rpc(financeA, DEPOSIT, [ids, 1, todayRange.d, null, key])
    expect(reused.ok === false && reused.error === 'idempotency_key_reused', `reused ${JSON.stringify(reused)}`)
    globalThis.depositId = ok.deposit_id
  })

  await testCase('COD11. a deposited collection cannot be deposited again (already_deposited)', async () => {
    const fresh = await newConsignment(dispatcherA, agencyA, agrA, siteA)
    const set = await rpc(dispatcherA, SET_TERMS, [fresh.id, 'to_pay', 10000, fresh.version])
    await deliver(dispatcherA, fresh.id, set.version)
    const c = await rpc(dispatcherA, RECORD, [fresh.id, 10000, 'cash', todayRange.d, null, nx('k-fresh')])
    expect(c.ok === true, `collect ${JSON.stringify(c)}`)
    const ok = await rpc(financeA, DEPOSIT, [[c.collection_id], 10000, todayRange.d, null, nx('k-once-1')])
    expect(ok.ok === true, `first deposit ${JSON.stringify(ok)}`)
    const twice = await rpc(financeA, DEPOSIT, [[c.collection_id], 10000, todayRange.d, null, nx('k-once-2')])
    expect(twice.ok === false && twice.error === 'already_deposited', `twice ${JSON.stringify(twice)}`)
  })

  await testCase('COD12. reconciliation: finance only; expected, collected (not yet deposited), deposited and variance per consignment', async () => {
    const dispatch = await rpc(dispatcherA, RECON, [todayRange.from, todayRange.d])
    expect(dispatch.ok === false && dispatch.error === 'forbidden_scope', `dispatcher ${JSON.stringify(dispatch)}`)
    const bad = await rpc(financeA, RECON, [todayRange.d, todayRange.from])
    expect(bad.ok === false && bad.error === 'invalid_range', `range ${JSON.stringify(bad)}`)
    const long = await rpc(financeA, RECON, ['2020-01-01', '2026-12-31'])
    expect(long.ok === false && long.error === 'range_too_long', `long ${JSON.stringify(long)}`)

    const out = await rpc(financeA, RECON, [todayRange.from, todayRange.d])
    expect(out.ok === true && Array.isArray(out.rows), `recon ${JSON.stringify(out)}`)
    const matrix = out.rows.find((r) => r.consignment_id === globalThis.matrixCid)
    // matrix consignment: COD 90000, 10000 by fleet, 10000 by finance, 10000 by dispatcher, 30000 of which are deposited
    // (COD09 and COD10 deposited the first three collections; their amounts total 30000 in the deposit).
    expect(matrix, 'matrix consignment missing from the reconciliation')
    expect(String(matrix.expected_paise) === '90000', `expected ${JSON.stringify(matrix)}`)
    expect(String(matrix.deposited_paise) === '30000', `deposited ${JSON.stringify(matrix)}`)
    expect(String(matrix.collected_paise) === '0', `collected ${JSON.stringify(matrix)}`)
    expect(String(matrix.variance_paise) === '60000', `variance ${JSON.stringify(matrix)}`)
    expect(
      Number(matrix.variance_paise) === Number(matrix.expected_paise) - Number(matrix.collected_paise) - Number(matrix.deposited_paise),
      `variance ${JSON.stringify(matrix)}`
    )
  })

  await testCase('COD13. RLS: dispatcher, fleet manager and finance read the ledger; viewer reads nothing; no client writes directly', async () => {
    for (const u of [dispatcherA, fleetA, financeA]) {
      const r = await asUser(u, `SELECT count(*)::int AS n FROM public.agency_consignment_collections`)
      expect(r.rows[0].n > 0, 'scoped staff cannot read collections')
      const d = await asUser(u, `SELECT count(*)::int AS n FROM public.agency_collection_deposits`)
      expect(d.rows[0].n > 0, 'scoped staff cannot read deposits')
    }
    const v1 = await asUser(viewerA, `SELECT count(*)::int AS n FROM public.agency_consignment_collections`)
    expect(v1.rows[0].n === 0, 'viewer read collections')
    const v2 = await asUser(viewerA, `SELECT count(*)::int AS n FROM public.agency_collection_deposits`)
    expect(v2.rows[0].n === 0, 'viewer read deposits')
    for (const u of [dispatcherA, financeA]) {
      await expectRaises(
        asUser(u, `INSERT INTO public.agency_consignment_collections (agency_id, consignment_id, amount_paise, mode, collected_on, idempotency_key)
                   VALUES ($1, $2, 1, 'cash', $3, $4)`, [agencyA, cod.id, todayRange.d, nx('direct')]),
        'permission denied'
      )
      await expectRaises(asUser(u, `UPDATE public.agency_consignment_collections SET amount_paise = 1`), 'permission denied')
      await expectRaises(asUser(u, `DELETE FROM public.agency_collection_deposits`), 'permission denied')
    }
  })

  await testCase('COD14. append-only: a collection amount cannot change, a row cannot be deleted, and a second deposit link is refused', async () => {
    const row = await suOne(`SELECT id FROM public.agency_consignment_collections WHERE id = $1`, [globalThis.idemCollection])
    await expectRaises(su(`UPDATE public.agency_consignment_collections SET amount_paise = 1 WHERE id = $1`, [row.id]), 'append-only')
    await expectRaises(su(`DELETE FROM public.agency_consignment_collections WHERE id = $1`, [row.id]), 'append-only')
    await expectRaises(su(`DELETE FROM public.agency_collection_deposits WHERE id = $1`, [globalThis.depositId]), 'append-only')
    await expectRaises(su(`UPDATE public.agency_collection_deposits SET deposited_paise = 1 WHERE id = $1`, [globalThis.depositId]), 'append-only')
    // A deposited collection cannot be re-linked to another deposit.
    const linked = await suOne(`SELECT id FROM public.agency_consignment_collections WHERE deposit_id = $1 LIMIT 1`, [globalThis.depositId])
    const other = await suOne(
      `INSERT INTO public.agency_collection_deposits (agency_id, deposited_paise, deposited_on, idempotency_key)
       VALUES ($1, 1, $2, $3) RETURNING id`,
      [agencyA, todayRange.d, nx('k-other-dep')]
    )
    await expectRaises(su(`UPDATE public.agency_consignment_collections SET deposit_id = $2 WHERE id = $1`, [linked.id, other.id]), 'append-only')
  })

  await testCase('COD15. cross-agency isolation: another agency cannot record, deposit or read this agency\'s collections', async () => {
    const cid = globalThis.matrixCid
    const rec = await rpc(dispatcherB, RECORD, [cid, 100, 'cash', todayRange.d, null, nx('k-cross-rec')])
    expect(rec.ok === false && rec.error === 'not_found', `cross record ${JSON.stringify(rec)}`)
    const ids = globalThis.matrixIds
    const dep = await rpc(financeB, DEPOSIT, [ids, 30000, todayRange.d, null, nx('k-cross-dep')])
    expect(dep.ok === false && dep.error === 'collection_not_found', `cross deposit ${JSON.stringify(dep)}`)
    const recon = await rpc(financeB, RECON, [todayRange.from, todayRange.d])
    expect(recon.ok === true && recon.rows.every((r) => r.consignment_id !== cid), 'agency B reconciliation shows agency A rows')
    const terms = await rpc(dispatcherB, SET_TERMS, [cid, 'tbb', 1, 1])
    expect(terms.ok === false && terms.error === 'not_found', `cross terms ${JSON.stringify(terms)}`)
    const rows = await asUser(dispatcherB, `SELECT count(*)::int AS n FROM public.agency_consignment_collections WHERE consignment_id = $1`, [cid])
    expect(rows.rows[0].n === 0, 'agency B read agency A collections')
  })

  await testCase('COD16. public tracking output never carries freight terms or COD', async () => {
    const { id, version } = await newConsignment(dispatcherA, agencyA, agrA, siteA)
    const set = await rpc(dispatcherA, SET_TERMS, [id, 'to_pay', 424242, version])
    expect(set.ok === true, `set ${JSON.stringify(set)}`)
    const link = await rpc(dispatcherA, `SELECT public.agency_consignment_tracking_link($1::uuid) AS r`, [id])
    expect(link.ok === true && typeof link.tracking_token === 'string', `token ${JSON.stringify(link)}`)
    const out = (await asAnon(`SELECT public.public_track_consignment($1::text) AS r`, [link.tracking_token])).rows[0].r
    const text = JSON.stringify(out)
    expect(out.ok === true, `track ${text}`)
    expect(!text.includes('to_pay') && !text.includes('freight_terms') && !text.includes('cod_amount') && !text.includes('424242'), `leaked: ${text}`)
  })

  const failed = results.filter((r) => !r.pass)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  if (failed.length) {
    console.log('FAILED:', failed.map((f) => f.name).join('; '))
    process.exit(1)
  }
}

main().catch((error) => {
  console.error('FAIL:', firstLine(error))
  process.exit(1)
})
