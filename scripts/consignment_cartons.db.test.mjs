#!/usr/bin/env node
/**
 * #70 item 5 (part 2): master and child cartons on a consignment — PGlite battery.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the full
 * supabase/migrations chain (including 20261203100000_consignment_cartons.sql) and calls
 * the RPC the way PostgREST does: `SET ROLE authenticated` with `request.jwt.claims`.
 *
 * Contract under test:
 *   - agency_consignment_set_cartons replaces the whole list in order and bumps cartons_revision.
 *   - Dispatcher, fleet manager and owner may save; finance and viewer get forbidden_scope; another
 *     agency gets not_found; anon cannot call it; no client role can write the table directly.
 *   - A stale revision gets version_conflict with the current revision.
 *   - Bad input is refused with the line index and field; size is all three or none.
 *   - At most 50 lines and 2,000 cartons in all.
 *   - Only a booked or picked-up LR can change; once in transit the count is locked.
 *   - agency_consignment_cartons_read returns the lines, their revision and the label fields together,
 *     to every consignment reader of that agency, never a token, and not_found to another agency.
 *   - The public tracking read does not expose cartons.
 *
 * Evidence class: local DB only (PGlite, single session). No hosted PostgREST behaviour.
 *
 * Usage:  node scripts/consignment_cartons.db.test.mjs   (from the repo root)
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


const setAs = async (userId, consignmentId, cartons, revision) =>
  (
    await asUser(userId, `SELECT public.agency_consignment_set_cartons($1::uuid, $2::jsonb, $3) AS r`, [
      consignmentId,
      cartons === undefined ? null : JSON.stringify(cartons),
      revision,
    ])
  ).rows[0].r
const readAs = async (userId, consignmentId) =>
  (await asUser(userId, `SELECT public.agency_consignment_cartons_read($1::uuid) AS r`, [consignmentId])).rows[0].r
const revisionOf = async (id) =>
  (await su(`SELECT cartons_revision FROM public.agency_consignments WHERE id = $1`, [id])).rows[0].cartons_revision
const rowsOf = async (id) =>
  (
    await su(
      `SELECT position, description, carton_count, weight_kg::text AS weight_kg,
              length_cm::text AS length_cm, width_cm::text AS width_cm, height_cm::text AS height_cm
       FROM public.agency_consignment_cartons WHERE consignment_id = $1 ORDER BY position`,
      [id]
    )
  ).rows
const setStatus = (id, status) => su(`UPDATE public.agency_consignments SET status = $2 WHERE id = $1`, [id, status])

const BOX = { description: '  Ceiling fans  ', carton_count: 12, weight_kg: 8.5, length_cm: 40, width_cm: 30, height_cm: 30.5 }
const SACK = { carton_count: 3 }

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

  await testCase('K01. a new consignment starts at revision 0 with no cartons', async () => {
    expect((await revisionOf(c1.id)) === 0, 'revision is not 0')
    expect((await rowsOf(c1.id)).length === 0, 'unexpected rows')
  })

  await testCase('K02. dispatcher saves two lines in order; the description is trimmed', async () => {
    const r = await setAs(dispatcherA, c1.id, [BOX, SACK], 0)
    expect(r.ok === true && r.revision === 1 && r.cartons.length === 2, JSON.stringify(r))
    const rows = await rowsOf(c1.id)
    expect(rows.length === 2, JSON.stringify(rows))
    expect(rows[0].position === 1 && rows[0].description === 'Ceiling fans' && rows[0].carton_count === 12, JSON.stringify(rows[0]))
    expect(rows[0].weight_kg === '8.50' && rows[0].length_cm === '40.0' && rows[0].height_cm === '30.5', JSON.stringify(rows[0]))
    expect(rows[1].description === null && rows[1].weight_kg === null && rows[1].length_cm === null, JSON.stringify(rows[1]))
    expect((await revisionOf(c1.id)) === 1, 'revision did not move')
  })

  await testCase('K03. a save replaces the whole list; an empty list clears it', async () => {
    const r = await setAs(fleetA, c1.id, [SACK], 1)
    expect(r.ok === true && r.revision === 2, JSON.stringify(r))
    const rows = await rowsOf(c1.id)
    expect(rows.length === 1 && rows[0].carton_count === 3 && rows[0].position === 1, JSON.stringify(rows))
    const cleared = await setAs(ownerA, c1.id, [], 2)
    expect(cleared.ok === true && cleared.revision === 3 && cleared.cartons.length === 0, JSON.stringify(cleared))
    expect((await rowsOf(c1.id)).length === 0, 'rows remain after clearing')
  })

  await testCase('K04. a stale revision is refused with the current one and changes nothing', async () => {
    const r = await setAs(dispatcherA, c1.id, [BOX], 1)
    expect(r.ok === false && r.error === 'version_conflict' && r.current_revision === 3, JSON.stringify(r))
    const nullRev = await setAs(dispatcherA, c1.id, [BOX], null)
    expect(nullRev.ok === false && nullRev.error === 'version_conflict', JSON.stringify(nullRev))
    expect((await rowsOf(c1.id)).length === 0 && (await revisionOf(c1.id)) === 3, 'state changed')
  })

  await testCase('K05. finance and viewer get forbidden_scope', async () => {
    for (const who of [financeA, viewerA]) {
      const r = await setAs(who, c1.id, [BOX], 3)
      expect(r.ok === false && r.error === 'forbidden_scope', JSON.stringify(r))
    }
  })

  await testCase('K06. another agency gets not_found and cannot read the rows', async () => {
    const r = await setAs(dispatcherB, c2.id, [BOX], 0)
    expect(r.ok === false && r.error === 'not_found', JSON.stringify(r))
    await setAs(dispatcherA, c2.id, [BOX], 0)
    const seen = (await asUser(dispatcherB, `SELECT count(*)::int AS n FROM public.agency_consignment_cartons`)).rows[0].n
    expect(seen === 0, `agency B sees ${seen} rows`)
    const own = (await asUser(viewerA, `SELECT count(*)::int AS n FROM public.agency_consignment_cartons`)).rows[0].n
    expect(own === 1, `viewer of agency A sees ${own} rows`)
  })

  await testCase('K07. anon cannot call the save, and no client role can write the table', async () => {
    await expectRaises(asAnon(`SELECT public.agency_consignment_set_cartons($1::uuid, '[]'::jsonb, 0)`, [c1.id]), 'permission denied')
    await expectRaises(
      asUser(
        dispatcherA,
        `INSERT INTO public.agency_consignment_cartons (consignment_id, agency_id, position, carton_count) VALUES ($1, $2, 1, 1)`,
        [c1.id, agencyA]
      ),
      'permission denied'
    )
    await expectRaises(asUser(dispatcherA, `DELETE FROM public.agency_consignment_cartons`), 'permission denied')
    await expectRaises(asUser(dispatcherA, `UPDATE public.agency_consignments SET cartons_revision = 99`), 'permission denied')
  })

  await testCase('K08. bad lines are refused with their index and field', async () => {
    const cases = [
      [[{ ...SACK, carton_count: 0 }], 1, 'carton_count'],
      [[{ ...SACK, carton_count: 2.5 }], 1, 'carton_count'],
      [[{ ...SACK, carton_count: '3' }], 1, 'carton_count'],
      [[{ ...SACK, carton_count: 2001 }], 1, 'carton_count'],
      [[{ description: 'x' }], 1, 'carton_count'],
      [[SACK, { ...SACK, description: 'x'.repeat(81) }], 2, 'description'],
      [[{ ...SACK, description: 5 }], 1, 'description'],
      [[{ ...SACK, weight_kg: 0 }], 1, 'weight_kg'],
      [[{ ...SACK, weight_kg: 10000.01 }], 1, 'weight_kg'],
      [[{ ...SACK, weight_kg: 1.005 }], 1, 'weight_kg'],
      [[{ ...SACK, weight_kg: '8' }], 1, 'weight_kg'],
      [[{ ...BOX, length_cm: 0 }], 1, 'length_cm'],
      [[{ ...BOX, width_cm: 1001 }], 1, 'width_cm'],
      [[{ ...BOX, height_cm: 30.55 }], 1, 'height_cm'],
      [[{ ...SACK, length_cm: 40, width_cm: 30 }], 1, 'size'],
      [[{ ...SACK, colour: 'red' }], 1, 'item'],
      [['12 cartons'], 1, 'item'],
    ]
    for (const [list, index, field] of cases) {
      const r = await setAs(dispatcherA, c1.id, list, 3)
      expect(r.ok === false && r.error === 'invalid_carton' && r.index === index && r.field === field, `${JSON.stringify(list)}: ${JSON.stringify(r)}`)
    }
    const notList = await setAs(dispatcherA, c1.id, { a: 1 }, 3)
    expect(notList.ok === false && notList.error === 'invalid_carton' && notList.field === 'list', JSON.stringify(notList))
    expect((await revisionOf(c1.id)) === 3, 'a refused save moved the revision')
  })

  await testCase('K09. at most 50 lines and 2,000 cartons in all', async () => {
    const lines = (n, each) => Array.from({ length: n }, () => ({ carton_count: each }))
    const r = await setAs(dispatcherA, c1.id, lines(51, 1), 3)
    expect(r.ok === false && r.error === 'too_many_lines', JSON.stringify(r))
    const over = await setAs(dispatcherA, c1.id, [{ carton_count: 1500 }, { carton_count: 501 }], 3)
    expect(over.ok === false && over.error === 'too_many_cartons', JSON.stringify(over))
    const ok = await setAs(dispatcherA, c1.id, lines(50, 40), 3)
    expect(ok.ok === true && ok.cartons.length === 50, JSON.stringify(ok).slice(0, 200))
  })

  await testCase('K10. only a booked or picked-up LR can change its cartons', async () => {
    for (const status of ['in_transit', 'delivered', 'receipt_confirmed', 'disputed']) {
      await setStatus(c2.id, status)
      const rev = await revisionOf(c2.id)
      const r = await setAs(dispatcherA, c2.id, [], rev)
      expect(r.ok === false && r.error === 'cartons_locked', `${status}: ${JSON.stringify(r)}`)
    }
    expect((await rowsOf(c2.id)).length === 1, 'locked rows changed')
    await setStatus(c2.id, 'picked_up')
    const r = await setAs(dispatcherA, c2.id, [BOX, SACK], await revisionOf(c2.id))
    expect(r.ok === true, JSON.stringify(r))
  })

  await testCase('K11. the read gives every reader scope the lines, revision and label fields, never a token', async () => {
    const agr = (await su(`SELECT o.agreement_id FROM public.agency_orders o JOIN public.agency_consignments c ON c.order_id = o.id WHERE c.id = $1`, [c2.id])).rows[0].agreement_id
    const orderId = (await su(`SELECT order_id FROM public.agency_consignments WHERE id = $1`, [c2.id])).rows[0].order_id
    const site = async (label, city, pin) => {
      const id = uid()
      await su(
        `INSERT INTO public.agency_client_sites (id, agency_id, agreement_id, site_kind, label, address_line, city, state, pincode, idempotency_key)
         VALUES ($1, $2, $3, 'ship_to', $4, '12 Ring Road', $5, 'Delhi', $6, $7)`,
        [id, agencyA, agr, label, city, pin, nx('site')]
      )
      return id
    }
    const from = await site('Okhla Warehouse', 'Delhi', '110020')
    const to = await site('Jaipur Depot', 'Jaipur', '302001')
    await su(
      `INSERT INTO public.agency_order_lines (id, agency_id, order_id, line_no, sku, quantity, unit, pickup_site_id, drop_site_id)
       VALUES ($1, $2, $3, 1, 'SKU-1', 15, 'carton', $4, $5)`,
      [uid(), agencyA, orderId, from, to]
    )
    const secrets = (await su(`SELECT tracking_token, qr_token, delivery_code FROM public.agency_consignments WHERE id = $1`, [c2.id])).rows[0]
    const rev = await revisionOf(c2.id)
    for (const who of [dispatcherA, fleetA, financeA, viewerA, ownerA]) {
      const r = await readAs(who, c2.id)
      expect(r.ok === true && r.revision === rev && r.status === 'picked_up' && r.gr_number === c2.gr, JSON.stringify(r).slice(0, 200))
      expect(r.agency_name === 'Alpha Transport Pvt Ltd' && r.client_name === 'Alpha2 Secret Client', JSON.stringify(r))
      expect(r.cartons.length === 2 && r.cartons[0].carton_count === 12 && Number(r.cartons[0].weight_kg) === 8.5, JSON.stringify(r.cartons))
      expect(r.pickups.length === 1 && r.pickups[0].city === 'Delhi' && r.pickups[0].pincode === '110020', JSON.stringify(r.pickups))
      expect(r.drops.length === 1 && r.drops[0].label === 'Jaipur Depot' && r.drops[0].city === 'Jaipur', JSON.stringify(r.drops))
      expect(!('address' in r.drops[0]), 'label read carries a street address')
      const text = JSON.stringify(r)
      for (const s of [secrets.tracking_token, secrets.qr_token, `"${secrets.delivery_code}"`]) expect(!text.includes(s), 'leaks a secret')
    }
  })

  await testCase('K12. another agency gets not_found from the read; anon cannot call it', async () => {
    const r = await readAs(dispatcherB, c2.id)
    expect(r.ok === false && r.error === 'not_found', JSON.stringify(r))
    await expectRaises(asAnon(`SELECT public.agency_consignment_cartons_read($1::uuid)`, [c2.id]), 'permission denied')
  })

  await testCase('K13. the public tracking read does not show cartons', async () => {
    const { tracking_token } = (await su(`SELECT tracking_token FROM public.agency_consignments WHERE id = $1`, [c2.id])).rows[0]
    const r = (await asAnon(`SELECT public.public_track_consignment($1) AS r`, [tracking_token])).rows[0].r
    expect(r.ok === true, JSON.stringify(r))
    const text = JSON.stringify(r)
    expect(!text.includes('Ceiling fans') && !('cartons' in r), text)
  })

  await testCase('K14. a suspended agency cannot save', async () => {
    await su(`UPDATE public.transport_agencies SET status = 'suspended' WHERE id = $1`, [agencyB])
    await expectRaises(setAs(dispatcherB, cB.id, [], 0), 'Agency approval is required')
  })

  const failed = results.filter((r) => !r.pass)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('FATAL', error)
  process.exit(1)
})
