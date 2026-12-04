#!/usr/bin/env node
/**
 * #70 follow-up: consignee name and WhatsApp phone for consignments — PGlite battery.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the full supabase/migrations
 * chain (including 20261207030000_consignee_phone.sql) and calls the RPCs the way PostgREST does per request:
 * `SET ROLE authenticated` / `SET ROLE anon` with `request.jwt.claims`.
 *
 * Contract under test:
 *   - Columns agency_consignments.consignee_name / consignee_phone and agency_order_lines.(same). The phone CHECK
 *     refuses any value that is not already E.164 as agency_messaging_phone_e164 returns it.
 *   - agency_consignment_create(uuid, text): identity unchanged; the consignee is taken from the order's lines
 *     when they name exactly one phone, and not otherwise. The form path is create then set_consignee.
 *   - agency_consignment_set_consignee: stores the normalised phone; an invalid phone is refused with
 *     invalid_phone and changes nothing; dispatcher and fleet manager edit; finance and viewer are refused; a stale
 *     version is refused; an invalid phone is refused; a consignment that is delivered (or later) is locked
 *     (consignee_locked) and keeps its consignee.
 *   - agency_consignment_consignee_read: dispatcher, fleet manager and finance read it; viewer is refused; another
 *     agency gets not_found.
 *   - Clients never SELECT the phone directly: agency_consignments and agency_order_lines reject a direct read of
 *     consignee_phone (permission denied) for every authenticated role.
 *   - The public tracking output never carries the consignee name or phone.
 *   - agency_order_import: a valid line with a consignee is stored; an invalid phone, an over-long name or two
 *     different phones for one order refuse the whole import and write nothing.
 *
 * Evidence class: local DB only (PGlite, single session). No hosted PostgREST behaviour.
 *
 * Usage:  node scripts/consignee_phone.db.test.mjs   (from the repo root)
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
const uid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`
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

const CREATE2 = `SELECT public.agency_consignment_create($1::uuid, $2::text) AS r`
const SET_CONSIGNEE = `SELECT public.agency_consignment_set_consignee($1::uuid, $2::text, $3::text, $4::int) AS r`
const READ_CONSIGNEE = `SELECT public.agency_consignment_consignee_read($1::uuid) AS r`
const EVENT = `SELECT public.agency_consignment_event($1::uuid, $2::text, $3::int, $4::text, $5::text) AS r`
const IMPORT = `SELECT public.agency_order_import($1::uuid, $2::text, $3::text, $4::jsonb) AS r`

const rpc = async (userId, sql, params) => (await asUser(userId, sql, params)).rows[0].r

async function consignmentFor(orderId) {
  return suOne(`SELECT * FROM public.agency_consignments WHERE order_id = $1`, [orderId])
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
let ownerA, agencyA, agrA, siteA, dispatcherA, fleetA, financeA, viewerA
let ownerB, agencyB, agrB, siteB, dispatcherB

async function setupFixtures() {
  ownerA = await createUser('cp-owner-a')
  agencyA = await createAgency(ownerA, 'Phone A')
  agrA = await seedAgreement(agencyA, 'Acme Cement')
  await seedSite(agencyA, agrA, 'bill_to', 'Head Office')
  siteA = await seedSite(agencyA, agrA, 'ship_to', 'Pune Depot')
  dispatcherA = await seedStaff(agencyA, 'cp-dispatcher-a', 'dispatcher')
  fleetA = await seedStaff(agencyA, 'cp-fleet-a', 'fleet_manager')
  financeA = await seedStaff(agencyA, 'cp-finance-a', 'finance')
  viewerA = await seedStaff(agencyA, 'cp-viewer-a', 'viewer')

  ownerB = await createUser('cp-owner-b')
  agencyB = await createAgency(ownerB, 'Phone B')
  agrB = await seedAgreement(agencyB, 'Beta Logistics')
  await seedSite(agencyB, agrB, 'bill_to', 'Head Office')
  siteB = await seedSite(agencyB, agrB, 'ship_to', 'Pune Depot')
  dispatcherB = await seedStaff(agencyB, 'cp-dispatcher-b', 'dispatcher')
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

  await testCase('CP01. the consignee columns exist on consignments and order lines; the phone CHECK refuses a non-normalised value', async () => {
    const cols = (
      await su(
        `SELECT table_name, column_name FROM information_schema.columns
         WHERE table_schema = 'public' AND column_name IN ('consignee_name', 'consignee_phone')
           AND table_name IN ('agency_consignments', 'agency_order_lines')`
      )
    ).rows
    expect(cols.length === 4, `expected 4 consignee columns, found ${cols.length}`)
    const order = await seedOrder(agencyA, agrA, siteA)
    await expectRaises(
      su(`INSERT INTO public.agency_order_lines (agency_id, order_id, line_no, sku, quantity, unit, consignee_phone)
          VALUES ($1, $2, 9, 'X', 1, 'kg', '98100 00000')`, [agencyA, order]),
      'check'
    )
    await expectRaises(
      su(`INSERT INTO public.agency_order_lines (agency_id, order_id, line_no, sku, quantity, unit, consignee_phone)
          VALUES ($1, $2, 9, 'X', 1, 'kg', '12345')`, [agencyA, order]),
      'check'
    )
  })

  await testCase('CP02. the form path (create, then set_consignee at version 1) stores the normalised phone and name; an invalid phone is refused and stores nothing', async () => {
    const order = await seedOrder(agencyA, agrA, siteA)
    const c = await rpc(dispatcherA, CREATE2, [order, nx('k-form')])
    expect(c.ok === true && c.version === 1, `create ${JSON.stringify(c)}`)
    const bad = await rpc(dispatcherA, SET_CONSIGNEE, [c.consignment_id, 'Ravi Traders', '12345', 1])
    expect(bad.ok === false && bad.error === 'invalid_phone', `bad phone ${JSON.stringify(bad)}`)
    const unchanged = await consignmentFor(order)
    expect(unchanged.consignee_phone === null && unchanged.version === 1, `refused edit changed the row ${JSON.stringify(unchanged)}`)
    const good = await rpc(dispatcherA, SET_CONSIGNEE, [c.consignment_id, ' Ravi Traders ', '98200 11122', 1])
    expect(good.ok === true && good.version === 2, `set ${JSON.stringify(good)}`)
    const row = await consignmentFor(order)
    expect(row.consignee_phone === '+919820011122', `phone ${row.consignee_phone}`)
    expect(row.consignee_name === 'Ravi Traders', `name ${row.consignee_name}`)
  })

  await testCase('CP03. the old 2-argument create still works and stores no consignee', async () => {
    const order = await seedOrder(agencyA, agrA, siteA)
    const r = await rpc(dispatcherA, CREATE2, [order, nx('k-old')])
    expect(r.ok === true && typeof r.gr_number === 'string', `old call ${JSON.stringify(r)}`)
    const row = await consignmentFor(order)
    expect(row.consignee_phone === null && row.consignee_name === null, 'old call stored a consignee')
  })

  await testCase('CP04. create with no consignee takes it from the order lines when they name one phone; not when they name two', async () => {
    const one = await seedOrder(agencyA, agrA, siteA)
    await su(
      `UPDATE public.agency_order_lines SET consignee_name = 'Line Consignee', consignee_phone = '+919811122233' WHERE order_id = $1`,
      [one]
    )
    const r1 = await rpc(dispatcherA, CREATE2, [one, nx('k-lines-one')])
    expect(r1.ok === true, `create ${JSON.stringify(r1)}`)
    const row1 = await consignmentFor(one)
    expect(row1.consignee_phone === '+919811122233' && row1.consignee_name === 'Line Consignee', `copied ${JSON.stringify(row1)}`)

    const two = await seedOrder(agencyA, agrA, siteA)
    await su(`UPDATE public.agency_order_lines SET consignee_phone = '+919811122233' WHERE order_id = $1 AND line_no = 1`, [two])
    await su(`UPDATE public.agency_order_lines SET consignee_phone = '+919811122299' WHERE order_id = $1 AND line_no = 2`, [two])
    const r2 = await rpc(dispatcherA, CREATE2, [two, nx('k-lines-two')])
    expect(r2.ok === true, `create two ${JSON.stringify(r2)}`)
    const row2 = await consignmentFor(two)
    expect(row2.consignee_phone === null, `two phones must not be copied, got ${row2.consignee_phone}`)
  })

  await testCase('CP05. set_consignee: dispatcher edits with the version lock; stale version, bad phone, finance and viewer are refused', async () => {
    const order = await seedOrder(agencyA, agrA, siteA)
    const c = await rpc(dispatcherA, CREATE2, [order, nx('k-edit')])
    const cid = c.consignment_id
    const ok = await rpc(dispatcherA, SET_CONSIGNEE, [cid, 'Ravi Traders', '98200 11122', 1])
    expect(ok.ok === true && ok.version === 2, `edit ${JSON.stringify(ok)}`)
    const row = await consignmentFor(order)
    expect(row.consignee_phone === '+919820011122' && row.version === 2, `stored ${JSON.stringify(row)}`)

    const stale = await rpc(dispatcherA, SET_CONSIGNEE, [cid, 'Other', '98200 11123', 1])
    expect(stale.ok === false && stale.error === 'version_conflict', `stale ${JSON.stringify(stale)}`)
    const bad = await rpc(dispatcherA, SET_CONSIGNEE, [cid, 'Other', '12345', 2])
    expect(bad.ok === false && bad.error === 'invalid_phone', `bad ${JSON.stringify(bad)}`)
    const fin = await rpc(financeA, SET_CONSIGNEE, [cid, 'Other', '98200 11123', 2])
    expect(fin.ok === false && fin.error === 'forbidden_scope', `finance ${JSON.stringify(fin)}`)
    const view = await rpc(viewerA, SET_CONSIGNEE, [cid, 'Other', '98200 11123', 2])
    expect(view.ok === false && view.error === 'forbidden_scope', `viewer ${JSON.stringify(view)}`)
    const fleet = await rpc(fleetA, SET_CONSIGNEE, [cid, 'Ravi Traders', '98200 11122', 2])
    expect(fleet.ok === true && fleet.version === 3, `fleet manager ${JSON.stringify(fleet)}`)
    const after = await consignmentFor(order)
    expect(after.consignee_phone === '+919820011122', 'a refused edit changed the phone')
    globalThis.editCid = cid
    globalThis.editOrder = order
  })

  await testCase('CP06. a delivered consignment is locked: set_consignee refuses (consignee_locked) and keeps the consignee', async () => {
    const cid = globalThis.editCid
    const v = (await consignmentFor(globalThis.editOrder)).version
    const step = async (event, version) => rpc(dispatcherA, EVENT, [cid, event, version, nx('k-ev'), null])
    expect((await step('pickup_scanned', v)).ok === true, 'pickup')
    expect((await step('transit_started', v + 1)).ok === true, 'transit')
    expect((await step('delivery_scanned', v + 2)).ok === true, 'delivery')
    const locked = await rpc(dispatcherA, SET_CONSIGNEE, [cid, '', '', v + 3])
    expect(locked.ok === false && locked.error === 'consignee_locked', `locked ${JSON.stringify(locked)}`)
    const row = await consignmentFor(globalThis.editOrder)
    expect(row.consignee_phone === '+919820011122' && row.status === 'delivered', `changed ${JSON.stringify(row)}`)
  })

  await testCase('CP07. consignee_read: dispatcher, fleet manager and finance read; viewer is refused; another agency gets not_found', async () => {
    const cid = globalThis.editCid
    const d = await rpc(dispatcherA, READ_CONSIGNEE, [cid])
    expect(d.ok === true && d.consignee_phone === '+919820011122' && d.consignee_name === 'Ravi Traders', `dispatcher ${JSON.stringify(d)}`)
    const f = await rpc(fleetA, READ_CONSIGNEE, [cid])
    expect(f.ok === true, `fleet ${JSON.stringify(f)}`)
    const fin = await rpc(financeA, READ_CONSIGNEE, [cid])
    expect(fin.ok === true, `finance ${JSON.stringify(fin)}`)
    const v = await rpc(viewerA, READ_CONSIGNEE, [cid])
    expect(v.ok === false && v.error === 'forbidden_scope', `viewer ${JSON.stringify(v)}`)
    const other = await rpc(dispatcherB, READ_CONSIGNEE, [cid])
    expect(other.ok === false && other.error === 'not_found', `other agency ${JSON.stringify(other)}`)
  })

  await testCase('CP08. no authenticated role can SELECT the phone directly (consignments and order lines); the RPC is the only path', async () => {
    const who = [dispatcherA, fleetA, financeA, viewerA]
    for (const u of who) {
      await expectRaises(asUser(u, `SELECT consignee_phone FROM public.agency_consignments`), 'permission denied')
      await expectRaises(asUser(u, `SELECT consignee_phone FROM public.agency_order_lines`), 'permission denied')
    }
    const ok = await asUser(viewerA, `SELECT id, gr_number FROM public.agency_consignments`)
    expect(ok.rows.length >= 1, 'viewer lost access to the non-phone columns')
    const lines = await asUser(viewerA, `SELECT id, sku FROM public.agency_order_lines`)
    expect(lines.rows.length >= 1, 'viewer lost access to the non-phone line columns')
  })

  await testCase('CP09. the public tracking output never carries the consignee name or phone', async () => {
    const order = await seedOrder(agencyA, agrA, siteA)
    const c = await rpc(dispatcherA, CREATE2, [order, nx('k-track')])
    const saved = await rpc(dispatcherA, SET_CONSIGNEE, [c.consignment_id, 'Secret Consignee Name', '98200 11199', 1])
    expect(saved.ok === true, `saved ${JSON.stringify(saved)}`)
    const link = await rpc(dispatcherA, `SELECT public.agency_consignment_tracking_link($1::uuid) AS r`, [c.consignment_id])
    expect(link.ok === true && typeof link.tracking_token === 'string', `token ${JSON.stringify(link)}`)
    const out = (await asAnon(`SELECT public.public_track_consignment($1::text) AS r`, [link.tracking_token])).rows[0].r
    const text = JSON.stringify(out)
    expect(out.ok === true, `track ${text}`)
    expect(!text.includes('98200') && !text.includes('919820011199') && !text.includes('Secret Consignee'), `leaked: ${text}`)
  })

  await testCase('CP10. order import stores a valid line consignee; an invalid phone refuses the whole import and writes nothing', async () => {
    const line = (ref, n, extra) => ({
      client_order_ref: ref, line_no: n, sku: 'IMP-SKU', description: null, quantity: '2', unit: 'kg',
      pickup_site: 'Head Office', drop_site: 'Pune Depot', pickup_from: null, pickup_to: null,
      delivery_from: null, delivery_to: null, stackable: true, fragile: false, ...extra,
    })
    const agreementRef = nx('imp-ref')
    const good = await rpc(dispatcherA, IMPORT, [
      agrA, nx('hash-good'), nx('k-imp-good'),
      JSON.stringify([line(agreementRef, 1, { consignee_name: 'Import Consignee', consignee_phone: '98200 11177' })]),
    ])
    expect(good.ok === true && good.state === 'created', `import ${JSON.stringify(good)}`)
    const row = await suOne(
      `SELECT l.consignee_phone, l.consignee_name FROM public.agency_order_lines l
         JOIN public.agency_orders o ON o.id = l.order_id WHERE o.client_order_ref = $1`,
      [agreementRef]
    )
    expect(row.consignee_phone === '+919820011177' && row.consignee_name === 'Import Consignee', `line ${JSON.stringify(row)}`)

    const badRef = nx('imp-bad')
    const before = (await su(`SELECT count(*)::int AS n FROM public.agency_orders WHERE client_order_ref = $1`, [badRef])).rows[0].n
    const bad = await rpc(dispatcherA, IMPORT, [
      agrA, nx('hash-bad'), nx('k-imp-bad'),
      JSON.stringify([line(badRef, 1, { consignee_phone: '12345' })]),
    ])
    expect(bad.ok === false && bad.error === 'invalid_lines', `bad phone ${JSON.stringify(bad)}`)
    expect(bad.problems.some((p) => /Consignee phone is not valid/.test(p.message)), `message ${JSON.stringify(bad.problems)}`)
    const after = (await su(`SELECT count(*)::int AS n FROM public.agency_orders WHERE client_order_ref = $1`, [badRef])).rows[0].n
    expect(before === after && after === 0, 'a refused import wrote an order')
  })

  await testCase('CP11. order import refuses two different consignee phones for one order, and an over-long consignee name', async () => {
    const ref = nx('imp-two')
    const mk = (n, phone) => ({
      client_order_ref: ref, line_no: n, sku: 'S', quantity: '1', unit: 'kg', pickup_site: 'Head Office',
      drop_site: 'Pune Depot', stackable: true, fragile: false, consignee_phone: phone,
    })
    const two = await rpc(dispatcherA, IMPORT, [agrA, nx('hash-two'), nx('k-two'), JSON.stringify([mk(1, '98200 11111'), mk(2, '98200 22222')])])
    expect(two.ok === false && two.error === 'invalid_lines', `two phones ${JSON.stringify(two)}`)
    expect(two.problems.some((p) => /different consignee phones/.test(p.message)), `message ${JSON.stringify(two.problems)}`)

    const longName = await rpc(dispatcherA, IMPORT, [
      agrA, nx('hash-long'), nx('k-long'),
      JSON.stringify([{ ...mk(1, '98200 33333'), consignee_name: 'X'.repeat(121) }]),
    ])
    expect(longName.ok === false && longName.error === 'invalid_lines', `long name ${JSON.stringify(longName)}`)
  })

  await testCase('CP12. another agency cannot create a consignment with consignee data for this agency\'s order', async () => {
    const order = await seedOrder(agencyA, agrA, siteA)
    const r = await rpc(dispatcherB, CREATE2, [order, nx('k-cross')])
    expect(r.ok === false && r.error === 'order_not_found', `cross agency ${JSON.stringify(r)}`)
    expect((await consignmentFor(order)) === undefined, 'cross-agency create wrote a row')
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
