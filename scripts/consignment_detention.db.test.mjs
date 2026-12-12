#!/usr/bin/env node
/**
 * #136 Detention: client free hours and rate, stop times on the LR, and the LR detention read — PGlite battery.
 *
 * It replays every migration on a real PostgreSQL engine (PGlite) and checks:
 *   - agency_client_set_detention: finance sets or clears the terms; partial or out-of-range terms and other
 *     agencies are refused; the table constraint holds for direct writes;
 *   - agency_consignment_set_stop_times: a dispatcher or fleet manager records arrival and release at pickup
 *     and drop with a version lock; finance and viewers get forbidden_scope; bad times are invalid_times;
 *     a stale version is version_conflict; another agency sees not_found;
 *   - agency_consignment_detention_read: returns the times and the client's terms; another agency gets not_found;
 *   - the three functions are SECURITY DEFINER with a pinned search_path and closed to anon.
 *
 * Usage:  node scripts/consignment_detention.db.test.mjs   (from the repo root)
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
const SET_TERMS = `SELECT public.agency_client_set_detention($1::uuid, $2::numeric, $3::bigint, $4::text) AS r`
const SET_TIMES = `SELECT public.agency_consignment_set_stop_times($1::uuid, $2::text, $3::timestamptz, $4::timestamptz, $5::int) AS r`
const READ = `SELECT public.agency_consignment_detention_read($1::uuid) AS r`

const rpc = async (userId, sql, params) => (await asUser(userId, sql, params)).rows[0].r
async function raisedBy(userId, sql, params) {
  try {
    await asUser(userId, sql, params)
    return null
  } catch (error) {
    return firstLine(error)
  }
}

const hoursAgo = (h) => new Date(Date.now() - h * 3_600_000).toISOString()

async function newConsignment(userId, agencyId, agreementId, siteId) {
  const order = await seedOrder(agencyId, agreementId, siteId)
  const c = await rpc(userId, CREATE, [order, nx('k-create')])
  expect(c.ok === true, `create ${JSON.stringify(c)}`)
  return { id: c.consignment_id, version: c.version }
}

let ownerA, agencyA, agrA, siteA, dispatcherA, fleetA, financeA, viewerA
let ownerB, agencyB, agrB, siteB, dispatcherB, financeB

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

  ownerA = await createUser('det-owner-a')
  agencyA = await createAgency(ownerA, 'Detention A')
  agrA = await seedAgreement(agencyA, 'Acme Cement')
  await seedSite(agencyA, agrA, 'bill_to', 'Head Office')
  siteA = await seedSite(agencyA, agrA, 'ship_to', 'Pune Depot')
  dispatcherA = await seedStaff(agencyA, 'det-dispatcher-a', 'dispatcher')
  fleetA = await seedStaff(agencyA, 'det-fleet-a', 'fleet_manager')
  financeA = await seedStaff(agencyA, 'det-finance-a', 'finance')
  viewerA = await seedStaff(agencyA, 'det-viewer-a', 'viewer')
  ownerB = await createUser('det-owner-b')
  agencyB = await createAgency(ownerB, 'Detention B')
  agrB = await seedAgreement(agencyB, 'Beta Logistics')
  await seedSite(agencyB, agrB, 'bill_to', 'Head Office')
  siteB = await seedSite(agencyB, agrB, 'ship_to', 'Pune Depot')
  dispatcherB = await seedStaff(agencyB, 'det-dispatcher-b', 'dispatcher')
  financeB = await seedStaff(agencyB, 'det-finance-b', 'finance')

  await testCase('DT01. the three functions are SECURITY DEFINER, search_path pinned, closed to anon', async () => {
    const rows = (
      await su(`SELECT p.proname, p.prosecdef, array_to_string(p.proconfig, ',') AS cfg,
                       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_x,
                       has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_x
                  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                 WHERE n.nspname = 'public'
                   AND p.proname IN ('agency_client_set_detention', 'agency_consignment_set_stop_times', 'agency_consignment_detention_read')`)
    ).rows
    expect(rows.length === 3, `expected 3 functions, found ${rows.length}`)
    for (const f of rows) {
      expect(f.prosecdef === true && /search_path=public/.test(f.cfg || ''), `${f.proname}: ${JSON.stringify(f)}`)
      expect(f.auth_x === true && f.anon_x === false, `${f.proname} grants ${JSON.stringify(f)}`)
    }
  })

  await testCase('DT02. finance sets the client terms, clears them, and the owner may too', async () => {
    const r = await rpc(financeA, SET_TERMS, [agrA, 4, 50000, 'hour'])
    expect(r.ok === true, `set ${JSON.stringify(r)}`)
    let a = await suOne(`SELECT detention_free_hours::float8 AS f, detention_rate_paise::bigint AS p, detention_rate_unit AS u FROM public.agency_client_agreements WHERE id = $1`, [agrA])
    expect(a.f === 4 && String(a.p) === '50000' && a.u === 'hour', `stored ${JSON.stringify(a)}`)
    const cleared = await rpc(ownerA, SET_TERMS, [agrA, null, null, null])
    expect(cleared.ok === true, `clear ${JSON.stringify(cleared)}`)
    a = await suOne(`SELECT detention_free_hours, detention_rate_unit FROM public.agency_client_agreements WHERE id = $1`, [agrA])
    expect(a.detention_free_hours === null && a.detention_rate_unit === null, `not cleared ${JSON.stringify(a)}`)
    const again = await rpc(ownerA, SET_TERMS, [agrA, 2.5, 120000, 'day'])
    expect(again.ok === true, `owner ${JSON.stringify(again)}`)
  })

  await testCase('DT03. partial or out-of-range terms, a dispatcher, and another agency are refused', async () => {
    const cases = [
      [[agrA, 4, null, 'hour'], 'Enter free hours, a rate and per hour or per day together.'],
      [[agrA, 80, 100, 'hour'], 'Free hours must be between 0 and 72.'],
      [[agrA, 1.25, 100, 'hour'], 'Free hours must be between 0 and 72.'],
      [[agrA, 4, 0, 'hour'], 'Detention rate must be between Rs 0.01 and Rs 1,00,000.'],
      [[agrA, 4, 100, 'week'], 'Choose per hour or per day.'],
    ]
    for (const [args, message] of cases) {
      const raised = await raisedBy(financeA, SET_TERMS, args)
      expect(raised === message, `${JSON.stringify(args)}: ${raised}`)
    }
    expect((await raisedBy(dispatcherA, SET_TERMS, [agrA, 4, 100, 'hour'])) !== null, 'dispatcher was allowed')
    expect((await raisedBy(financeB, SET_TERMS, [agrA, 4, 100, 'hour'])) === 'Client agreement not found or access denied.', 'other agency')
    await expectRaises(su(`UPDATE public.agency_client_agreements SET detention_free_hours = 4 WHERE id = $1`, [agrB]), 'check')
  })

  await testCase('DT04. a dispatcher records pickup and drop times with the version lock, and the read returns them with the terms', async () => {
    const c = await newConsignment(dispatcherA, agencyA, agrA, siteA)
    const arrived = hoursAgo(10)
    const released = hoursAgo(4)
    const r1 = await rpc(dispatcherA, SET_TIMES, [c.id, 'pickup', arrived, released, c.version])
    expect(r1.ok === true && r1.version === c.version + 1, `pickup ${JSON.stringify(r1)}`)
    const r2 = await rpc(fleetA, SET_TIMES, [c.id, 'drop', hoursAgo(2), null, r1.version])
    expect(r2.ok === true && r2.drop_released_at === null, `drop ${JSON.stringify(r2)}`)
    const read = await rpc(viewerA, READ, [c.id])
    expect(read.ok === true && read.version === r2.version, `read ${JSON.stringify(read)}`)
    expect(Date.parse(read.pickup_arrived_at) === Date.parse(arrived) && Date.parse(read.pickup_released_at) === Date.parse(released), `times ${JSON.stringify(read)}`)
    expect(Number(read.free_hours) === 2.5 && Number(read.rate_paise) === 120000 && read.rate_unit === 'day' && read.client_name === 'Acme Cement', `terms ${JSON.stringify(read)}`)
    const cleared = await rpc(dispatcherA, SET_TIMES, [c.id, 'drop', null, null, r2.version])
    expect(cleared.ok === true && cleared.drop_arrived_at === null, `clear ${JSON.stringify(cleared)}`)
  })

  await testCase('DT05. finance and viewers get forbidden_scope, and nothing changes', async () => {
    const c = await newConsignment(dispatcherA, agencyA, agrA, siteA)
    for (const who of [financeA, viewerA]) {
      const r = await rpc(who, SET_TIMES, [c.id, 'pickup', hoursAgo(3), hoursAgo(1), c.version])
      expect(r.ok === false && r.error === 'forbidden_scope', `reply ${JSON.stringify(r)}`)
    }
    const row = await suOne(`SELECT pickup_arrived_at, version FROM public.agency_consignments WHERE id = $1`, [c.id])
    expect(row.pickup_arrived_at === null && row.version === c.version, `changed ${JSON.stringify(row)}`)
  })

  await testCase('DT06. bad stops and times are refused, a stale version is a conflict, another agency sees not_found', async () => {
    const c = await newConsignment(dispatcherA, agencyA, agrA, siteA)
    expect((await rpc(dispatcherA, SET_TIMES, [c.id, 'depot', hoursAgo(3), null, c.version])).error === 'invalid_stop', 'stop')
    const future = new Date(Date.now() + 3_600_000).toISOString()
    for (const [arrived, released] of [
      [null, hoursAgo(1)],
      [hoursAgo(1), hoursAgo(3)],
      [future, null],
      [hoursAgo(1), future],
      ['1999-12-31T00:00:00Z', null],
      [hoursAgo(24 * 40), hoursAgo(1)],
    ]) {
      const r = await rpc(dispatcherA, SET_TIMES, [c.id, 'pickup', arrived, released, c.version])
      expect(r.ok === false && r.error === 'invalid_times', `${arrived} / ${released}: ${JSON.stringify(r)}`)
    }
    const stale = await rpc(dispatcherA, SET_TIMES, [c.id, 'pickup', hoursAgo(3), null, c.version + 5])
    expect(stale.error === 'version_conflict' && stale.current_version === c.version, `stale ${JSON.stringify(stale)}`)
    const other = await rpc(dispatcherB, SET_TIMES, [c.id, 'pickup', hoursAgo(3), null, c.version])
    expect(other.error === 'not_found', `other ${JSON.stringify(other)}`)
    expect((await rpc(dispatcherB, READ, [c.id])).error === 'not_found', 'other read')
    await expectRaises(
      su(`UPDATE public.agency_consignments SET drop_arrived_at = now(), drop_released_at = now() - interval '1 hour' WHERE id = $1`, [c.id]),
      'check'
    )
  })

  await testCase('DT07. authenticated staff can read the new LR columns (column grants)', async () => {
    const c = await newConsignment(dispatcherA, agencyA, agrA, siteA)
    const rows = (await asUser(viewerA, `SELECT pickup_arrived_at, drop_released_at FROM public.agency_consignments WHERE id = $1`, [c.id])).rows
    expect(rows.length === 1, `rows ${rows.length}`)
  })

  void siteB
  const failed = results.filter((r) => !r.pass)
  console.log(`\n${results.length - failed.length}/${results.length} cases passed`)
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('FATAL', error)
  process.exit(1)
})
