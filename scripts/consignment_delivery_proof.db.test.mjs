#!/usr/bin/env node
/**
 * #70 item 3 (part 1): proof of delivery for a consignment — PGlite battery.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the full
 * supabase/migrations chain (including 20261203090000_consignment_delivery_proof.sql) and calls
 * the RPCs the way PostgREST does: `SET ROLE authenticated` with `request.jwt.claims`.
 *
 * Contract under test:
 *   - agency_consignment_record_delivery moves in_transit -> delivered with a 'delivery_scanned' event
 *     and one delivery record; dispatcher, fleet manager and owner may record; finance and viewer get
 *     forbidden_scope; another agency gets not_found; anon cannot call it.
 *   - The receiver's name is required; damaged / short need a note; only in_transit can be delivered;
 *     a stale version is refused; a replay returns the same answer; a reused key is refused.
 *   - A right code marks the delivery code_confirmed; a wrong code is counted and kept, and the fifth
 *     locks the code for 15 minutes; no code means code_confirmed false.
 *   - The code, its counters and the delivery table are not readable or writable by client roles, the
 *     code never changes, and a delivery record is never changed.
 *   - agency_consignment_delivery_proof returns the PDF's data to every reader scope, never a token or
 *     the code, and not_found to another agency.
 *   - Public tracking shows the code before delivery and never after.
 *
 * Evidence class: local DB only (PGlite, single session). No hosted PostgREST behaviour.
 *
 * Usage:  node scripts/consignment_delivery_proof.db.test.mjs   (from the repo root)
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

const record_ = async (userId, consignmentId, o = {}) =>
  (
    await asUser(
      userId,
      `SELECT public.agency_consignment_record_delivery($1::uuid, $2, $3, $4, $5, $6, $7) AS r`,
      [consignmentId, o.version ?? null, o.key ?? nx('dlv'), o.receivedBy ?? 'Suresh Kumar', o.condition ?? 'good', o.note ?? null, o.code ?? null]
    )
  ).rows[0].r
const stateOf = async (id) =>
  (
    await su(
      `SELECT status, version, delivery_code, delivery_code_failures, delivery_code_locked_until, tracking_token
       FROM public.agency_consignments WHERE id = $1`,
      [id]
    )
  ).rows[0]
const toTransit = (id) => su(`UPDATE public.agency_consignments SET status = 'in_transit' WHERE id = $1`, [id])
const deliveryOf = async (id) =>
  (await su(`SELECT * FROM public.agency_consignment_deliveries WHERE consignment_id = $1`, [id])).rows[0]
const proofAs = async (userId, id) =>
  (await asUser(userId, `SELECT public.agency_consignment_delivery_proof($1::uuid) AS r`, [id])).rows[0].r
const track = async (token) => (await asAnon(`SELECT public.public_track_consignment($1) AS r`, [token])).rows[0].r
const wrongCode = (code) => String((Number(code) + 1) % 10000).padStart(4, '0')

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
  const c3 = await seedConsignment(agencyA, 'Alpha3')
  const c4 = await seedConsignment(agencyA, 'Alpha4')
  const cB = await seedConsignment(agencyB, 'Beta')

  await testCase('P01. every consignment gets a 4-digit code with no failures', async () => {
    const codes = []
    for (const c of [c1, c2, c3, c4, cB]) {
      const s = await stateOf(c.id)
      expect(/^[0-9]{4}$/.test(s.delivery_code) && s.delivery_code_failures === 0 && s.delivery_code_locked_until === null, JSON.stringify(s))
      codes.push(s.delivery_code)
    }
    expect(new Set(codes).size >= 3, 'codes do not look random: ' + codes.join(','))
  })

  await testCase('P02. public tracking shows the code before delivery', async () => {
    const s = await stateOf(c1.id)
    const r = await track(s.tracking_token)
    expect(r.ok === true && r.delivery_code === s.delivery_code, JSON.stringify(r))
  })

  await testCase('P03. client roles cannot read the code, its counters or the delivery table, nor write them', async () => {
    await expectRaises(asUser(dispatcherA, `SELECT delivery_code FROM public.agency_consignments`), 'permission denied')
    await expectRaises(asUser(dispatcherA, `SELECT delivery_code_failures FROM public.agency_consignments`), 'permission denied')
    await expectRaises(asUser(dispatcherA, `SELECT * FROM public.agency_consignment_deliveries`), 'permission denied')
    await expectRaises(
      asUser(dispatcherA, `INSERT INTO public.agency_consignment_deliveries (consignment_id, agency_id, received_by, condition, code_confirmed) VALUES ($1, $2, 'x', 'good', true)`, [c1.id, agencyA]),
      'permission denied'
    )
    await expectRaises(asAnon(`SELECT * FROM public.agency_consignment_deliveries`), 'permission denied')
  })

  await testCase('P04. only an LR in transit can be delivered', async () => {
    const s = await stateOf(c1.id)
    const r = await record_(dispatcherA, c1.id, { version: s.version })
    expect(r.ok === false && r.error === 'illegal_transition', JSON.stringify(r))
  })

  await testCase('P05. finance and viewer get forbidden_scope; another agency gets not_found; anon cannot call', async () => {
    await toTransit(c1.id)
    const s = await stateOf(c1.id)
    for (const who of [financeA, viewerA]) {
      const r = await record_(who, c1.id, { version: s.version })
      expect(r.ok === false && r.error === 'forbidden_scope', JSON.stringify(r))
    }
    const other = await record_(dispatcherB, c1.id, { version: s.version })
    expect(other.ok === false && other.error === 'not_found', JSON.stringify(other))
    await expectRaises(
      asAnon(`SELECT public.agency_consignment_record_delivery($1::uuid, 1, 'k', 'x', 'good', NULL, NULL)`, [c1.id]),
      'permission denied'
    )
    expect((await stateOf(c1.id)).status === 'in_transit', 'state changed')
  })

  await testCase('P06. input rules: receiver required, known condition, note for damaged or short, current version', async () => {
    const s = await stateOf(c1.id)
    const cases = [
      [{ receivedBy: '  ' }, 'invalid_receiver'],
      [{ receivedBy: 'x'.repeat(121) }, 'invalid_receiver'],
      [{ condition: 'lost' }, 'invalid_condition'],
      [{ condition: 'damaged' }, 'note_required'],
      [{ condition: 'short', note: '   ' }, 'note_required'],
      [{ note: 'n'.repeat(501) }, 'note_too_long'],
    ]
    for (const [o, error] of cases) {
      const r = await record_(dispatcherA, c1.id, { version: s.version, ...o })
      expect(r.ok === false && r.error === error, `${JSON.stringify(o).slice(0, 60)} -> ${JSON.stringify(r)}`)
    }
    const stale = await record_(dispatcherA, c1.id, { version: s.version - 1 })
    expect(stale.ok === false && stale.error === 'version_conflict' && stale.current_version === s.version, JSON.stringify(stale))
    expect((await stateOf(c1.id)).status === 'in_transit' && !(await deliveryOf(c1.id)), 'state changed')
  })

  await testCase('P07. a wrong code is refused, counted and kept; the attempts left go down', async () => {
    const s = await stateOf(c1.id)
    const r1 = await record_(dispatcherA, c1.id, { version: s.version, code: wrongCode(s.delivery_code) })
    expect(r1.ok === false && r1.error === 'code_incorrect' && r1.attempts_remaining === 4, JSON.stringify(r1))
    const r2 = await record_(fleetA, c1.id, { version: s.version, code: 'abcd' })
    expect(r2.ok === false && r2.error === 'code_incorrect' && r2.attempts_remaining === 3, JSON.stringify(r2))
    const after = await stateOf(c1.id)
    expect(after.delivery_code_failures === 2 && after.status === 'in_transit' && after.version === s.version, JSON.stringify(after))
  })

  await testCase('P08. the right code delivers the LR, code confirmed, with one event and one record', async () => {
    const s = await stateOf(c1.id)
    const key = nx('dlv')
    const r = await record_(dispatcherA, c1.id, { version: s.version, key, code: ` ${s.delivery_code.slice(0, 2)} ${s.delivery_code.slice(2)} ` })
    expect(r.ok === true && r.status === 'delivered' && r.version === s.version + 1 && r.code_confirmed === true, JSON.stringify(r))
    const after = await stateOf(c1.id)
    expect(after.status === 'delivered' && after.delivery_code_failures === 0 && after.delivery_code === s.delivery_code, JSON.stringify(after))
    const d = await deliveryOf(c1.id)
    expect(d.received_by === 'Suresh Kumar' && d.condition === 'good' && d.code_confirmed === true && d.recorded_by === dispatcherA, JSON.stringify(d))
    const ev = (await su(`SELECT * FROM public.agency_consignment_events WHERE consignment_id = $1 AND event = 'delivery_scanned'`, [c1.id])).rows
    expect(ev.length === 1 && ev[0].to_status === 'delivered' && ev[0].note.includes('Received by Suresh Kumar') && ev[0].note.includes('delivery code confirmed'), JSON.stringify(ev))
    const replay = await record_(dispatcherA, c1.id, { version: s.version, key })
    expect(replay.ok === true && replay.replay === true && replay.version === s.version + 1 && replay.code_confirmed === true, JSON.stringify(replay))
    const reused = await record_(dispatcherA, c2.id, { version: 1, key })
    expect(reused.ok === false && reused.error === 'idempotency_key_reused', JSON.stringify(reused))
  })

  await testCase('P09. after delivery the tracking page no longer shows the code', async () => {
    const r = await track((await stateOf(c1.id)).tracking_token)
    expect(r.ok === true && r.status === 'delivered' && r.delivery_code === null, JSON.stringify(r))
  })

  await testCase('P10. no code: delivered with code_confirmed false; damaged with a note', async () => {
    await toTransit(c2.id)
    const s = await stateOf(c2.id)
    const r = await record_(ownerA, c2.id, { version: s.version, condition: 'damaged', note: '2 cartons wet' })
    expect(r.ok === true && r.code_confirmed === false, JSON.stringify(r))
    const d = await deliveryOf(c2.id)
    expect(d.condition === 'damaged' && d.note === '2 cartons wet' && d.code_confirmed === false, JSON.stringify(d))
  })

  await testCase('P11. the fifth wrong code locks the code for 15 minutes, even for the right code', async () => {
    await toTransit(c3.id)
    const s = await stateOf(c3.id)
    for (let i = 1; i <= 4; i++) {
      const r = await record_(dispatcherA, c3.id, { version: s.version, code: wrongCode(s.delivery_code) })
      expect(r.ok === false && r.error === 'code_incorrect' && r.attempts_remaining === 5 - i, JSON.stringify(r))
    }
    const fifth = await record_(dispatcherA, c3.id, { version: s.version, code: wrongCode(s.delivery_code) })
    expect(fifth.ok === false && fifth.error === 'code_locked' && typeof fifth.locked_until === 'string', JSON.stringify(fifth))
    const right = await record_(dispatcherA, c3.id, { version: s.version, code: s.delivery_code })
    expect(right.ok === false && right.error === 'code_locked', JSON.stringify(right))
    const locked = await stateOf(c3.id)
    expect(locked.status === 'in_transit' && locked.delivery_code_locked_until !== null, JSON.stringify(locked))
    await su(`UPDATE public.agency_consignments SET delivery_code_locked_until = now() - interval '1 second' WHERE id = $1`, [c3.id])
    const later = await record_(dispatcherA, c3.id, { version: s.version, code: s.delivery_code })
    expect(later.ok === true && later.code_confirmed === true, JSON.stringify(later))
  })

  await testCase('P12. the code never changes and a delivery record is never changed or deleted', async () => {
    await expectRaises(su(`UPDATE public.agency_consignments SET delivery_code = '0000' WHERE id = $1`, [c4.id]), 'immutable')
    await expectRaises(su(`UPDATE public.agency_consignment_deliveries SET received_by = 'x' WHERE consignment_id = $1`, [c1.id]), 'append-only')
    await expectRaises(su(`DELETE FROM public.agency_consignment_deliveries WHERE consignment_id = $1`, [c1.id]), 'append-only')
  })

  await testCase('P13. the proof read gives every reader scope the PDF data, never a token or the code', async () => {
    await su(
      `INSERT INTO public.agency_consignment_goods_invoices (consignment_id, agency_id, position, invoice_number, invoice_value, eway_bill_number, packages)
       VALUES ($1, $2, 1, 'INV-9', 1500, '123456789012', 4)`,
      [c1.id, agencyA]
    )
    const agr = (await su(`SELECT agreement_id FROM public.agency_orders o JOIN public.agency_consignments c ON c.order_id = o.id WHERE c.id = $1`, [c1.id])).rows[0].agreement_id
    const orderId = (await su(`SELECT order_id FROM public.agency_consignments WHERE id = $1`, [c1.id])).rows[0].order_id
    const site = async (label, pin) => {
      const id = uid()
      await su(
        `INSERT INTO public.agency_client_sites (id, agency_id, agreement_id, site_kind, label, address_line, city, state, pincode, idempotency_key)
         VALUES ($1, $2, $3, 'ship_to', $4, '12 Ring Road', 'Delhi', 'Delhi', $5, $6)`,
        [id, agencyA, agr, label, pin, nx('site')]
      )
      return id
    }
    const from = await site('Okhla Warehouse', '110020')
    const to = await site('Jaipur Depot', '302001')
    await su(
      `INSERT INTO public.agency_order_lines (id, agency_id, order_id, line_no, sku, quantity, unit, pickup_site_id, drop_site_id)
       VALUES ($1, $2, $3, 1, 'SKU-1', 10, 'carton', $4, $5)`,
      [uid(), agencyA, orderId, from, to]
    )
    const s = await stateOf(c1.id)
    for (const who of [dispatcherA, fleetA, financeA, viewerA, ownerA]) {
      const r = await proofAs(who, c1.id)
      expect(r.ok === true && r.gr_number === c1.gr && r.status === 'delivered', JSON.stringify(r).slice(0, 200))
      expect(r.agency.company_name === 'Alpha Transport Pvt Ltd' && r.order.client_name === 'Alpha Secret Client', JSON.stringify(r.agency) + JSON.stringify(r.order))
      expect(r.delivery.received_by === 'Suresh Kumar' && r.delivery.code_confirmed === true, JSON.stringify(r.delivery))
      expect(Array.isArray(r.events) && r.events.some((e) => e.status === 'delivered'), JSON.stringify(r.events))
      expect(r.invoices.length === 1 && r.invoices[0].invoice_number === 'INV-9' && r.invoices[0].packages === 4, JSON.stringify(r.invoices))
      expect(r.pickups.length === 1 && r.pickups[0].label === 'Okhla Warehouse' && r.pickups[0].pincode === '110020', JSON.stringify(r.pickups))
      expect(r.drops.length === 1 && r.drops[0].label === 'Jaipur Depot', JSON.stringify(r.drops))
      const text = JSON.stringify(r)
      expect(!text.includes(`"${s.delivery_code}"`) && !text.includes(s.tracking_token), 'leaks a secret')
      expect(!('qr_token' in r) && !('delivery_code' in r) && !('tracking_token' in r), 'leaks a key')
    }
    const before = await proofAs(dispatcherA, c4.id)
    expect(before.ok === true && before.delivery === null, JSON.stringify(before.delivery))
  })

  await testCase('P14. another agency gets not_found from the proof read; anon cannot call it', async () => {
    const r = await proofAs(dispatcherB, c1.id)
    expect(r.ok === false && r.error === 'not_found', JSON.stringify(r))
    await expectRaises(asAnon(`SELECT public.agency_consignment_delivery_proof($1::uuid)`, [c1.id]), 'permission denied')
  })

  await testCase('P15. a suspended agency cannot record a delivery', async () => {
    await toTransit(cB.id)
    await su(`UPDATE public.transport_agencies SET status = 'suspended' WHERE id = $1`, [agencyB])
    await expectRaises(record_(dispatcherB, cB.id, { version: 1 }), 'Agency approval is required')
    await su(`UPDATE public.transport_agencies SET status = 'approved' WHERE id = $1`, [agencyB])
  })

  const failed = results.filter((r) => !r.pass)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('FATAL', error)
  process.exit(1)
})
