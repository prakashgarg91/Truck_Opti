#!/usr/bin/env node
/**
 * #70 item 5 (part 1): goods invoices and e-way bill numbers on a consignment — PGlite battery.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the full
 * supabase/migrations chain (including 20261203070000_consignment_goods_invoices.sql) and calls
 * the RPC the way PostgREST does: `SET ROLE authenticated` with `request.jwt.claims`.
 *
 * Contract under test:
 *   - agency_consignment_set_goods_invoices replaces the whole list in order and bumps goods_revision.
 *   - Dispatcher, fleet manager and owner may save; finance and viewer get forbidden_scope; another
 *     agency gets not_found; anon cannot call it; no client role can write the table directly.
 *   - A stale revision gets version_conflict with the current revision.
 *   - Bad input is refused with the item index and field; duplicates are refused.
 *   - Once delivered (or receipt-confirmed / disputed) the list is locked.
 *   - agency_consignment_goods_invoices_read returns one LR's list and its revision together, to every
 *     consignment reader of that agency, and not_found to another agency.
 *   - The public tracking read does not expose invoices.
 *
 * Evidence class: local DB only (PGlite, single session). No hosted PostgREST behaviour.
 *
 * Usage:  node scripts/consignment_goods_invoices.db.test.mjs   (from the repo root)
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
const uid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`
let nonce = 0
const nx = (prefix) => `${prefix}-${++nonce}`

async function su(sql, params = []) {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', '{}', false)`)
  return db.query(sql, params)
}

async function asUser(userId, sql, params = []) {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ sub: userId, role: 'authenticated' })])
  await db.exec('SET ROLE authenticated')
  try {
    return await db.query(sql, params)
  } finally {
    await db.exec('RESET ROLE')
  }
}

async function asAnon(sql, params = []) {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', '{}', false)`)
  await db.exec('SET ROLE anon')
  try {
    return await db.query(sql, params)
  } finally {
    await db.exec('RESET ROLE')
  }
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
    `INSERT INTO public.transport_agencies (id, user_id, company_name, city, status, gstin, pan_number, contact_phone)
     VALUES ($1, $2, $3, 'Delhi', 'approved', $4, $5, '9999999999')`,
    [id, ownerId, `${tag} Transport Pvt Ltd`, `07ABCDE${1000 + seq}A1Z5`, `ABCDE${4000 + seq}Q`]
  )
  return id
}

async function seedStaff(agencyId, tag, scope) {
  const userId = await createUser(tag)
  await su(`INSERT INTO public.agency_memberships (id, agency_id, user_id, scope, status) VALUES ($1, $2, $3, $4, 'active')`, [
    uid(), agencyId, userId, scope,
  ])
  return userId
}

async function seedConsignment(agencyId, tag) {
  const agr = uid()
  await su(
    `INSERT INTO public.agency_client_agreements (id, agency_id, client_name, status, idempotency_key)
     VALUES ($1, $2, $3, 'active', $4)`,
    [agr, agencyId, `${tag} Secret Client`, nx('agr')]
  )
  const order = uid()
  await su(
    `INSERT INTO public.agency_orders (id, agency_id, agreement_id, client_order_ref, status, version)
     VALUES ($1, $2, $3, $4, 'planned', 1)`,
    [order, agencyId, agr, nx('ref')]
  )
  const id = uid()
  const gr = `AGY/2026-27/${String(seq).padStart(6, '0')}`
  await su(
    `INSERT INTO public.agency_consignments (id, agency_id, order_id, gr_number, status, qr_token, idempotency_key)
     VALUES ($1, $2, $3, $4, 'created', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), $5)`,
    [id, agencyId, order, gr, nx('con')]
  )
  await su(
    `INSERT INTO public.agency_consignment_events (consignment_id, agency_id, event, from_status, to_status, note, version_after, created_at)
     VALUES ($1, $2, 'created', NULL, 'created', 'call Ramesh on 98100 00000', 1, now() - interval '2 hours')`,
    [id, agencyId]
  )
  return { id, gr }
}


const setAs = async (userId, consignmentId, invoices, revision) =>
  (
    await asUser(userId, `SELECT public.agency_consignment_set_goods_invoices($1::uuid, $2::jsonb, $3) AS r`, [
      consignmentId,
      invoices === undefined ? null : JSON.stringify(invoices),
      revision,
    ])
  ).rows[0].r
const revisionOf = async (id) =>
  (await su(`SELECT goods_revision FROM public.agency_consignments WHERE id = $1`, [id])).rows[0].goods_revision
const rowsOf = async (id) =>
  (
    await su(
      `SELECT position, invoice_number, invoice_date::text AS invoice_date, invoice_value::text AS invoice_value,
              eway_bill_number, packages
       FROM public.agency_consignment_goods_invoices WHERE consignment_id = $1 ORDER BY position`,
      [id]
    )
  ).rows
const setStatus = (id, status) => su(`UPDATE public.agency_consignments SET status = $2 WHERE id = $1`, [id, status])

const INV1 = { invoice_number: 'INV/24-25/001', invoice_date: '2026-11-30', invoice_value: 62500.5, eway_bill_number: '1234 5678 9012', packages: 12 }
const INV2 = { invoice_number: 'INV/24-25/002', invoice_value: 18000 }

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

  const ownerA = await createUser('owner-a')
  const agencyA = await createAgency(ownerA, 'Alpha')
  const dispatcherA = await seedStaff(agencyA, 'disp-a', 'dispatcher')
  const fleetA = await seedStaff(agencyA, 'fleet-a', 'fleet_manager')
  const financeA = await seedStaff(agencyA, 'fin-a', 'finance')
  const viewerA = await seedStaff(agencyA, 'view-a', 'viewer')
  const ownerB = await createUser('owner-b')
  const agencyB = await createAgency(ownerB, 'Beta')
  const dispatcherB = await seedStaff(agencyB, 'disp-b', 'dispatcher')

  const c1 = await seedConsignment(agencyA, 'Alpha')
  const c2 = await seedConsignment(agencyA, 'Alpha2')
  const cB = await seedConsignment(agencyB, 'Beta')

  await testCase('G01. a new consignment starts at revision 0 with no invoices', async () => {
    expect((await revisionOf(c1.id)) === 0, 'revision is not 0')
    expect((await rowsOf(c1.id)).length === 0, 'unexpected rows')
  })

  await testCase('G02. dispatcher saves two invoices in order; e-way bill spaces are removed', async () => {
    const r = await setAs(dispatcherA, c1.id, [INV1, INV2], 0)
    expect(r.ok === true && r.revision === 1, JSON.stringify(r))
    expect(r.invoices.length === 2 && r.invoices[0].eway_bill_number === '123456789012', JSON.stringify(r.invoices))
    const rows = await rowsOf(c1.id)
    expect(rows.length === 2, JSON.stringify(rows))
    expect(rows[0].position === 1 && rows[0].invoice_number === 'INV/24-25/001', JSON.stringify(rows[0]))
    expect(rows[0].invoice_value === '62500.50' && rows[0].invoice_date === '2026-11-30' && rows[0].packages === 12, JSON.stringify(rows[0]))
    expect(rows[1].eway_bill_number === null && rows[1].invoice_date === null && rows[1].packages === null, JSON.stringify(rows[1]))
    expect((await revisionOf(c1.id)) === 1, 'revision did not move')
  })

  await testCase('G03. a save replaces the whole list; an empty list clears it', async () => {
    const r = await setAs(fleetA, c1.id, [INV2], 1)
    expect(r.ok === true && r.revision === 2, JSON.stringify(r))
    const rows = await rowsOf(c1.id)
    expect(rows.length === 1 && rows[0].invoice_number === 'INV/24-25/002' && rows[0].position === 1, JSON.stringify(rows))
    const cleared = await setAs(ownerA, c1.id, [], 2)
    expect(cleared.ok === true && cleared.revision === 3 && cleared.invoices.length === 0, JSON.stringify(cleared))
    expect((await rowsOf(c1.id)).length === 0, 'rows remain after clearing')
  })

  await testCase('G04. a stale revision is refused with the current one and changes nothing', async () => {
    const r = await setAs(dispatcherA, c1.id, [INV1], 1)
    expect(r.ok === false && r.error === 'version_conflict' && r.current_revision === 3, JSON.stringify(r))
    const nullRev = await setAs(dispatcherA, c1.id, [INV1], null)
    expect(nullRev.ok === false && nullRev.error === 'version_conflict', JSON.stringify(nullRev))
    expect((await rowsOf(c1.id)).length === 0 && (await revisionOf(c1.id)) === 3, 'state changed')
  })

  await testCase('G05. finance and viewer get forbidden_scope', async () => {
    for (const who of [financeA, viewerA]) {
      const r = await setAs(who, c1.id, [INV1], 3)
      expect(r.ok === false && r.error === 'forbidden_scope', JSON.stringify(r))
    }
  })

  await testCase('G06. another agency gets not_found and cannot read the rows', async () => {
    const r = await setAs(dispatcherB, c2.id, [INV1], 0)
    expect(r.ok === false && r.error === 'not_found', JSON.stringify(r))
    await setAs(dispatcherA, c2.id, [INV1], 0)
    const seen = (await asUser(dispatcherB, `SELECT count(*)::int AS n FROM public.agency_consignment_goods_invoices`)).rows[0].n
    expect(seen === 0, `agency B sees ${seen} rows`)
    const own = (await asUser(viewerA, `SELECT count(*)::int AS n FROM public.agency_consignment_goods_invoices`)).rows[0].n
    expect(own === 1, `viewer of agency A sees ${own} rows`)
  })

  await testCase('G07. anon cannot call the save, and no client role can write the table', async () => {
    await expectRaises(
      asAnon(`SELECT public.agency_consignment_set_goods_invoices($1::uuid, '[]'::jsonb, 0)`, [c1.id]),
      'permission denied'
    )
    await expectRaises(
      asUser(
        dispatcherA,
        `INSERT INTO public.agency_consignment_goods_invoices (consignment_id, agency_id, position, invoice_number, invoice_value)
         VALUES ($1, $2, 1, 'X', 1)`,
        [c1.id, agencyA]
      ),
      'permission denied'
    )
    await expectRaises(asUser(dispatcherA, `DELETE FROM public.agency_consignment_goods_invoices`), 'permission denied')
    await expectRaises(asUser(dispatcherA, `UPDATE public.agency_consignments SET goods_revision = 99`), 'permission denied')
  })

  await testCase('G08. bad items are refused with their index and field', async () => {
    const cases = [
      [[{ ...INV2, invoice_number: '   ' }], 1, 'invoice_number'],
      [[{ ...INV2, invoice_number: 'x'.repeat(41) }], 1, 'invoice_number'],
      [[{ ...INV2, invoice_number: 7 }], 1, 'invoice_number'],
      [[INV2, { ...INV1, invoice_date: '2026-02-30' }], 2, 'invoice_date'],
      [[{ ...INV1, invoice_date: '30/11/2026' }], 1, 'invoice_date'],
      [[{ ...INV1, invoice_date: '2999-01-01' }], 1, 'invoice_date'],
      [[{ ...INV2, invoice_value: -1 }], 1, 'invoice_value'],
      [[{ ...INV2, invoice_value: '18000' }], 1, 'invoice_value'],
      [[{ ...INV2, invoice_value: 10.555 }], 1, 'invoice_value'],
      [[{ invoice_number: 'A' }], 1, 'invoice_value'],
      [[{ ...INV1, eway_bill_number: '12345678901' }], 1, 'eway_bill_number'],
      [[{ ...INV1, eway_bill_number: '12345678901A' }], 1, 'eway_bill_number'],
      [[{ ...INV1, eway_bill_number: 123456789012 }], 1, 'eway_bill_number'],
      [[{ ...INV1, packages: 0 }], 1, 'packages'],
      [[{ ...INV1, packages: 2.5 }], 1, 'packages'],
      [[{ ...INV1, packages: 100000 }], 1, 'packages'],
      [[{ ...INV2, note: 'x' }], 1, 'item'],
      [['INV-1'], 1, 'item'],
    ]
    for (const [list, index, field] of cases) {
      const r = await setAs(dispatcherA, c1.id, list, 3)
      expect(r.ok === false && r.error === 'invalid_invoice' && r.index === index && r.field === field, `${JSON.stringify(list)}: ${JSON.stringify(r)}`)
    }
    const notList = await setAs(dispatcherA, c1.id, { a: 1 }, 3)
    expect(notList.ok === false && notList.error === 'invalid_invoice' && notList.field === 'list', JSON.stringify(notList))
    expect((await revisionOf(c1.id)) === 3, 'a refused save moved the revision')
  })

  await testCase('G09. duplicate invoice numbers (any case) and e-way bills are refused', async () => {
    const d1 = await setAs(dispatcherA, c1.id, [INV2, { ...INV2, invoice_number: 'inv/24-25/002 ' }], 3)
    expect(d1.ok === false && d1.error === 'duplicate_invoice' && d1.index === 2, JSON.stringify(d1))
    const d2 = await setAs(dispatcherA, c1.id, [INV1, { ...INV2, eway_bill_number: '123456789012' }], 3)
    expect(d2.ok === false && d2.error === 'duplicate_eway_bill' && d2.index === 2, JSON.stringify(d2))
  })

  await testCase('G10. more than 50 invoices are refused; 50 are fine', async () => {
    const many = (n) => Array.from({ length: n }, (_, i) => ({ invoice_number: `N-${i + 1}`, invoice_value: 100 }))
    const r = await setAs(dispatcherA, c1.id, many(51), 3)
    expect(r.ok === false && r.error === 'too_many_invoices', JSON.stringify(r))
    const ok = await setAs(dispatcherA, c1.id, many(50), 3)
    expect(ok.ok === true && ok.invoices.length === 50, JSON.stringify(ok).slice(0, 200))
  })

  await testCase('G11. once delivered, receipt-confirmed or disputed the list is locked', async () => {
    for (const status of ['delivered', 'receipt_confirmed', 'disputed']) {
      await setStatus(c2.id, status)
      const rev = await revisionOf(c2.id)
      const r = await setAs(dispatcherA, c2.id, [], rev)
      expect(r.ok === false && r.error === 'invoices_locked', `${status}: ${JSON.stringify(r)}`)
    }
    expect((await rowsOf(c2.id)).length === 1, 'locked rows changed')
    for (const status of ['picked_up', 'in_transit']) {
      await setStatus(c2.id, status)
      const rev = await revisionOf(c2.id)
      const r = await setAs(dispatcherA, c2.id, [INV1], rev)
      expect(r.ok === true, `${status}: ${JSON.stringify(r)}`)
    }
  })

  await testCase('G12. the public tracking read does not show invoices or e-way bills', async () => {
    const { tracking_token } = (await su(`SELECT tracking_token FROM public.agency_consignments WHERE id = $1`, [c2.id])).rows[0]
    const r = (await asAnon(`SELECT public.public_track_consignment($1) AS r`, [tracking_token])).rows[0].r
    expect(r.ok === true, JSON.stringify(r))
    const text = JSON.stringify(r)
    expect(!text.includes('INV/24-25') && !text.includes('123456789012'), text)
  })

  await testCase('G13. a suspended agency cannot save', async () => {
    await su(`UPDATE public.transport_agencies SET status = 'suspended' WHERE id = $1`, [agencyB])
    await expectRaises(setAs(dispatcherB, cB.id, [], 0), 'Agency approval is required')
  })

  await testCase('G14. the read returns the list and its revision together, for every reader scope', async () => {
    const rev = await revisionOf(c1.id)
    for (const who of [dispatcherA, fleetA, financeA, viewerA, ownerA]) {
      const r = (await asUser(who, `SELECT public.agency_consignment_goods_invoices_read($1::uuid) AS r`, [c1.id])).rows[0].r
      expect(r.ok === true && r.revision === rev && r.status === 'created' && r.invoices.length === 50, JSON.stringify(r).slice(0, 200))
      expect(r.invoices[0].invoice_number === 'N-1' && r.invoices[49].invoice_number === 'N-50', 'order lost')
    }
  })

  await testCase('G15. another agency and anon cannot read one LR\'s invoices', async () => {
    await su(`UPDATE public.transport_agencies SET status = 'approved' WHERE id = $1`, [agencyB])
    const r = (await asUser(dispatcherB, `SELECT public.agency_consignment_goods_invoices_read($1::uuid) AS r`, [c1.id])).rows[0].r
    expect(r.ok === false && r.error === 'not_found', JSON.stringify(r))
    await expectRaises(asAnon(`SELECT public.agency_consignment_goods_invoices_read($1::uuid)`, [c1.id]), 'permission denied')
  })

  // #138: e-way bill valid until (20261212110000_eway_bill_valid_until.sql).
  const cv = await seedConsignment(agencyA, 'valid-until')
  const UNTIL = '2026-12-13T23:59:00+05:30'

  await testCase('G16. valid until is saved, echoed and read back with its e-way bill', async () => {
    const r = await setAs(dispatcherA, cv.id, [{ ...INV1, eway_valid_until: UNTIL }, INV2], await revisionOf(cv.id))
    expect(r.ok === true, JSON.stringify(r))
    expect(Date.parse(r.invoices[0].eway_valid_until) === Date.parse(UNTIL) && r.invoices[1].eway_valid_until === null, JSON.stringify(r.invoices))
    const read = (await asUser(viewerA, `SELECT public.agency_consignment_goods_invoices_read($1::uuid) AS r`, [cv.id])).rows[0].r
    expect(read.ok === true && Date.parse(read.invoices[0].eway_valid_until) === Date.parse(UNTIL), JSON.stringify(read).slice(0, 300))
    const row = (await su(`SELECT eway_valid_until FROM public.agency_consignment_goods_invoices WHERE consignment_id = $1 AND position = 1`, [cv.id])).rows[0]
    expect(new Date(row.eway_valid_until).getTime() === Date.parse(UNTIL), String(row.eway_valid_until))
  })

  await testCase('G17. a save without the key keeps working and stores no validity', async () => {
    const r = await setAs(dispatcherA, cv.id, [INV1], await revisionOf(cv.id))
    expect(r.ok === true && r.invoices[0].eway_valid_until === null, JSON.stringify(r))
  })

  await testCase('G18. a bad valid until is refused with its index and field', async () => {
    const cases = [
      [[{ ...INV2, eway_valid_until: UNTIL }], 1],
      [[INV2, { ...INV1, eway_valid_until: '13/12/2026 11:59 PM' }], 2],
      [[{ ...INV1, eway_valid_until: '2026-12-13T23:59:00' }], 1],
      [[{ ...INV1, eway_valid_until: '2026-02-30T10:00:00+05:30' }], 1],
      [[{ ...INV1, eway_valid_until: '1999-12-31T10:00:00+05:30' }], 1],
      [[{ ...INV1, eway_valid_until: '2999-01-01T10:00:00+05:30' }], 1],
      [[{ ...INV1, eway_valid_until: 1765650000 }], 1],
    ]
    for (const [list, index] of cases) {
      const before = await revisionOf(cv.id)
      const r = await setAs(dispatcherA, cv.id, list, before)
      expect(r.ok === false && r.error === 'invalid_invoice' && r.index === index && r.field === 'eway_valid_until', `${JSON.stringify(list)} -> ${JSON.stringify(r)}`)
      expect((await revisionOf(cv.id)) === before, 'revision moved on a refusal')
    }
  })

  await testCase('G19. the table refuses a valid until without an e-way bill', async () => {
    await expectRaises(
      su(`UPDATE public.agency_consignment_goods_invoices SET eway_bill_number = NULL, eway_valid_until = now() WHERE consignment_id = $1`, [cv.id]),
      'agency_consignment_goods_invoices_valid_until_needs_ewb'
    )
  })

  const failed = results.filter((r) => !r.pass)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('FATAL', error)
  process.exit(1)
})
