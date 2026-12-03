#!/usr/bin/env node
/**
 * #70 item 1: public tracking link for a consignment — PGlite battery.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the full
 * supabase/migrations chain (including 20261203060000_public_consignment_tracking.sql) and calls
 * the RPCs the way PostgREST does: `SET ROLE anon` / `SET ROLE authenticated` with `request.jwt.claims`.
 *
 * Contract under test:
 *   - Every consignment has its own random 64-hex tracking_token, distinct from qr_token, that no client
 *     role can select and no role can change.
 *   - agency_consignment_tracking_link: dispatcher, fleet_manager and the owner read the token; finance
 *     and viewer get forbidden_scope; another agency gets not_found; anon cannot call it.
 *   - public_track_consignment (anon): returns exactly gr_number, status, agency_name, updated_at,
 *     events [{status, at}] in order and delivery_code (the receiver's 4-digit code, only until delivery),
 *     and nothing else (no notes, actors, order, client or ids).
 *   - Malformed, unknown, qr_token-as-link and suspended-agency tokens all answer not_found.
 *
 * Evidence class: local DB only (PGlite, single session). No hosted PostgREST behaviour.
 *
 * Usage:  node scripts/public_consignment_tracking.db.test.mjs   (from the repo root)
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

async function trackingToken(consignmentId) {
  return (await su(`SELECT tracking_token, qr_token FROM public.agency_consignments WHERE id = $1`, [consignmentId])).rows[0]
}

const linkAs = async (userId, consignmentId) =>
  (await asUser(userId, `SELECT public.agency_consignment_tracking_link($1::uuid) AS r`, [consignmentId])).rows[0].r
const trackAnon = async (token) => (await asAnon(`SELECT public.public_track_consignment($1) AS r`, [token])).rows[0].r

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

  await testCase('P00. consignments that exist before the migration each get their own token', async () => {
    // Replays the chain up to the migration on a second engine, seeds two consignments, then applies it.
    const pre = await PGlite.create({ extensions: { uuid_ossp } })
    await pre.exec(BOOTSTRAP)
    const target = '20261203060000_public_consignment_tracking.sql'
    for (const file of files.filter((f) => f < target)) await pre.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'))
    await pre.exec(`
      INSERT INTO auth.users (id, email) VALUES ('00000000-0000-4000-9000-000000000001', 'pre@example.com');
      INSERT INTO public.users (id, email) VALUES ('00000000-0000-4000-9000-000000000001', 'pre@example.com');
      INSERT INTO public.transport_agencies (id, user_id, company_name, city, status, gstin, pan_number)
        VALUES ('00000000-0000-4000-9000-000000000002', '00000000-0000-4000-9000-000000000001', 'Pre', 'Delhi', 'approved', '07ABCDE9999A1Z5', 'ABCDE9999Q');
      INSERT INTO public.agency_client_agreements (id, agency_id, client_name, status, idempotency_key)
        VALUES ('00000000-0000-4000-9000-000000000003', '00000000-0000-4000-9000-000000000002', 'C', 'active', 'k');
      INSERT INTO public.agency_orders (id, agency_id, agreement_id, client_order_ref, status)
        VALUES ('00000000-0000-4000-9000-000000000004', '00000000-0000-4000-9000-000000000002', '00000000-0000-4000-9000-000000000003', 'r1', 'planned'),
               ('00000000-0000-4000-9000-000000000005', '00000000-0000-4000-9000-000000000002', '00000000-0000-4000-9000-000000000003', 'r2', 'planned');
      INSERT INTO public.agency_consignments (agency_id, order_id, gr_number, qr_token, idempotency_key)
        VALUES ('00000000-0000-4000-9000-000000000002', '00000000-0000-4000-9000-000000000004', 'G1', 'q1', 'i1'),
               ('00000000-0000-4000-9000-000000000002', '00000000-0000-4000-9000-000000000005', 'G2', 'q2', 'i2');
    `)
    await pre.exec(readFileSync(join(MIGRATIONS_DIR, target), 'utf8'))
    const rows = (await pre.query(`SELECT tracking_token FROM public.agency_consignments`)).rows
    expect(rows.length === 2 && rows.every((r) => /^[0-9a-f]{64}$/.test(r.tracking_token)), JSON.stringify(rows))
    expect(rows[0].tracking_token !== rows[1].tracking_token, 'existing consignments share one token')
    await pre.close()
  })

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

  await testCase('P01. each consignment gets its own 64-hex tracking token, distinct from its QR token', async () => {
    const t1 = await trackingToken(c1.id)
    const t2 = await trackingToken(c2.id)
    expect(/^[0-9a-f]{64}$/.test(t1.tracking_token), `token ${t1.tracking_token}`)
    expect(t1.tracking_token !== t2.tracking_token, 'two consignments share a token')
    expect(t1.tracking_token !== t1.qr_token, 'tracking token equals the QR token')
  })

  await testCase('P02. no client role can select tracking_token', async () => {
    const r = (
      await su(
        `SELECT has_column_privilege('authenticated', 'public.agency_consignments', 'tracking_token', 'SELECT') AS auth,
                has_column_privilege('anon', 'public.agency_consignments', 'tracking_token', 'SELECT') AS anon`
      )
    ).rows[0]
    expect(r.auth === false && r.anon === false, JSON.stringify(r))
    await expectRaises(asUser(dispatcherA, `SELECT tracking_token FROM public.agency_consignments`), 'permission denied')
  })

  await testCase('P03. tracking_token can never change, even for the superuser', async () => {
    await expectRaises(
      su(`UPDATE public.agency_consignments SET tracking_token = repeat('a', 64) WHERE id = $1`, [c1.id]),
      'immutable'
    )
  })

  await testCase('P04. dispatcher, fleet manager and owner read the link token', async () => {
    const { tracking_token } = await trackingToken(c1.id)
    for (const who of [dispatcherA, fleetA, ownerA]) {
      const r = await linkAs(who, c1.id)
      expect(r.ok === true && r.tracking_token === tracking_token, JSON.stringify(r))
    }
  })

  await testCase('P05. finance and viewer get forbidden_scope; another agency gets not_found', async () => {
    for (const who of [financeA, viewerA]) {
      const r = await linkAs(who, c1.id)
      expect(r.ok === false && r.error === 'forbidden_scope', JSON.stringify(r))
    }
    const r = await linkAs(dispatcherB, c1.id)
    expect(r.ok === false && r.error === 'not_found', JSON.stringify(r))
  })

  await testCase('P06. anon cannot call the link RPC', async () => {
    await expectRaises(asAnon(`SELECT public.agency_consignment_tracking_link($1::uuid)`, [c1.id]), 'permission denied')
  })

  await testCase('P07. anon tracking returns only GR, status, agency name, time, the status trail and the delivery code', async () => {
    const { tracking_token } = await trackingToken(c1.id)
    const r = await trackAnon(tracking_token)
    expect(r.ok === true, JSON.stringify(r))
    expect(
      JSON.stringify(Object.keys(r).sort()) === JSON.stringify(['agency_name', 'delivery_code', 'events', 'gr_number', 'ok', 'status', 'updated_at']),
      `keys ${Object.keys(r)}`
    )
    expect(r.gr_number === c1.gr && r.status === 'created' && r.agency_name === 'Alpha Transport Pvt Ltd', JSON.stringify(r))
    expect(typeof r.delivery_code === 'string' && /^[0-9]{4}$/.test(r.delivery_code), `code ${r.delivery_code}`)
    expect(r.events.length === 1 && JSON.stringify(Object.keys(r.events[0]).sort()) === '["at","status"]', JSON.stringify(r.events))
    const text = JSON.stringify(r)
    for (const secret of ['Ramesh', '98100', 'Secret Client', c1.id, agencyA, '9999999999']) {
      expect(!text.includes(secret), `leaks ${secret}`)
    }
  })

  await testCase('P08. a status change shows on the link, with the trail in time order', async () => {
    await su(`UPDATE public.agency_consignments SET status = 'picked_up', version = 2, updated_at = now() WHERE id = $1`, [c1.id])
    await su(
      `INSERT INTO public.agency_consignment_events (consignment_id, agency_id, event, from_status, to_status, version_after)
       VALUES ($1, $2, 'pickup_scanned', 'created', 'picked_up', 2)`,
      [c1.id, agencyA]
    )
    const { tracking_token } = await trackingToken(c1.id)
    const r = await trackAnon(tracking_token)
    expect(r.status === 'picked_up', JSON.stringify(r))
    expect(r.events.map((e) => e.status).join(',') === 'created,picked_up', JSON.stringify(r.events))
  })

  await testCase('P09. an upper-case or padded copy of the token still works', async () => {
    const { tracking_token } = await trackingToken(c1.id)
    const r = await trackAnon(`  ${tracking_token.toUpperCase()} `)
    expect(r.ok === true && r.gr_number === c1.gr, JSON.stringify(r))
  })

  await testCase('P10. malformed, unknown and QR tokens all answer not_found', async () => {
    const { qr_token } = await trackingToken(c1.id)
    for (const bad of [null, '', 'abc', "' OR 1=1 --", c1.gr, 'f'.repeat(64), qr_token]) {
      const r = await trackAnon(bad)
      expect(r.ok === false && r.error === 'not_found' && Object.keys(r).length === 2, `${bad}: ${JSON.stringify(r)}`)
    }
  })

  await testCase('P11. a signed-in user of another agency can open the link too', async () => {
    const { tracking_token } = await trackingToken(c2.id)
    const r = (await asUser(dispatcherB, `SELECT public.public_track_consignment($1) AS r`, [tracking_token])).rows[0].r
    expect(r.ok === true && r.gr_number === c2.gr, JSON.stringify(r))
  })

  await testCase('P12. a suspended agency\'s links answer not_found', async () => {
    const { tracking_token } = await trackingToken(cB.id)
    expect((await trackAnon(tracking_token)).ok === true, 'should work before suspension')
    await su(`UPDATE public.transport_agencies SET status = 'suspended' WHERE id = $1`, [agencyB])
    const r = await trackAnon(tracking_token)
    expect(r.ok === false && r.error === 'not_found', JSON.stringify(r))
  })

  const failed = results.filter((r) => !r.pass)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('FATAL', error)
  process.exit(1)
})
