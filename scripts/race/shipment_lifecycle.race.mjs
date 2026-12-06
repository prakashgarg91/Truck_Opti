#!/usr/bin/env node
/**
 * Concurrency battery on REAL PostgreSQL for the customer shipment lifecycle (gap audit BOOK-3 and
 * BOOK-4; migrations 20261210040000_one_driver_per_shipment.sql and 20261210041000_shipment_cancel.sql).
 *
 * The PGlite battery scripts/shipment_lifecycle.db.test.mjs is one session, so it can only replay the
 * second call after the first commits. Here every iteration fires two business calls at the same moment
 * from two INDEPENDENT connections (own backend each, see _realPg.mjs), with a 0-3 ms jitter on one
 * side, on fresh rows. Business refusals are data; invariants are checked against the database
 * afterwards and are never weakened to make a run green. A deadlock or any other unexpected error is a
 * violation.
 *
 * Scenarios:
 *   S1 two drivers accept the same shipment at once (a third driver holds a pending offer too)
 *      exactly one accept wins; the loser gets a controlled refusal and no active job; the shipment
 *      holds exactly one taken offer; every other offer is cancelled.
 *   S2 the customer cancels while a driver accepts
 *      cancel always succeeds (an accept is not a trip start); the accept wins or is refused; either
 *      way the shipment ends cancelled, no offer is pending or accepted, and the driver has no
 *      active job.
 *   S3 the customer cancels while the accepted driver reaches pickup
 *      either the pickup wins (cancel replies trip_started; shipment pending, offer pickup_arrived,
 *      driver still on the job) or the cancel wins (the step replies SHIPMENT_CANCELLED; offer
 *      cancelled, driver freed). Nothing in between.
 *
 * Usage:  RACE_MODULES=<folder with embedded-postgres and pg> node scripts/race/shipment_lifecycle.race.mjs
 *         RACE_ITERATIONS=40 ... (default 60)
 * Exit 0 = every invariant held; exit 1 = a violation or an unexpected database error.
 */

import { randomUUID } from 'node:crypto'
import { startServer } from './_realPg.mjs'

const DEFAULT_ITERATIONS = 60
const ITERATIONS = (() => {
  const raw = process.env.RACE_ITERATIONS
  if (raw === undefined || raw.trim() === '') return DEFAULT_ITERATIONS
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1) {
    console.error(`FAIL: RACE_ITERATIONS must be a positive integer, got ${JSON.stringify(raw)}`)
    process.exit(1)
  }
  return n
})()

/** Refusals respond_to_job_offer raises on purpose. */
const ACCEPT_REFUSALS = new Set([
  'This shipment has already been accepted by another driver.',
  'Job offer is no longer available',
])

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const firstLine = (error) => String(error && error.message ? error.message : error).split('\n')[0].trim()
const parseJson = (value) => (typeof value === 'string' ? JSON.parse(value) : value)

let s
let customerUserId
let counter = 0
const next = () => ++counter

const q = (sql, params) => s.admin.query(sql, params)
const rowsOf = async (sql, params) => (await q(sql, params)).rows
const oneRow = async (sql, params) => (await rowsOf(sql, params))[0]

async function createUser(tag) {
  const id = randomUUID()
  const email = `${tag}-${next()}@race.example.com`
  await q(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, '{}'::jsonb)`, [id, email])
  await q(`INSERT INTO public.users (id, email) VALUES ($1, $2)`, [id, email])
  return id
}

async function freshDriver() {
  const k = next()
  const userId = await createUser('race-drv')
  const driverId = randomUUID()
  await q(
    `INSERT INTO public.drivers (id, user_id, full_name, phone, vehicle_type, rc_number, status, is_online, pan_number)
     VALUES ($1, $2, $3, $4, 'tata_407', $5, 'approved', true, 'ABCDE1234F')`,
    [driverId, userId, `Race Driver ${k}`, `8${String(k).padStart(9, '0')}`, `DL01RC${1000 + k}`]
  )
  return { userId, driverId }
}

async function freshShipment() {
  const id = randomUUID()
  await q(
    `INSERT INTO public.shipments
       (id, shipment_id, customer_id, created_by, origin, destination, status, total_weight, estimated_cost,
        vehicle_type, pickup_date, goods_description, estimated_value)
     VALUES ($1, $2, NULL, $3, 'Delhi', 'Jaipur', 'pending', 1200, 18500, 'tata_407', '2026-12-12', 'Electronics', 75000)`,
    [id, `RACE-SHIP-${next()}-${Date.now()}`, customerUserId]
  )
  return id
}

async function pendingOffer(shipmentId, driverId) {
  const id = randomUUID()
  await q(
    `INSERT INTO public.job_offers (id, shipment_id, driver_id, offered_at, expires_at, status)
     VALUES ($1, $2, $3, now(), now() + interval '1 day', 'pending')`,
    [id, shipmentId, driverId]
  )
  return id
}

const offersOf = (shipmentId) => rowsOf(`SELECT id, driver_id, status FROM public.job_offers WHERE shipment_id = $1`, [shipmentId])
const activeJobOf = async (driverId) => (await oneRow(`SELECT active_job_id FROM public.drivers WHERE id = $1`, [driverId])).active_job_id
const shipmentStatus = async (id) => (await oneRow(`SELECT status FROM public.shipments WHERE id = $1`, [id])).status

// Business calls, each on its own connection as the signed-in user.
const accept = async (conn, offerId) => (await conn.query(`SELECT * FROM public.respond_to_job_offer($1::uuid, true, NULL)`, [offerId])).rows[0]
const cancel = async (conn, shipmentId) => parseJson((await conn.query(`SELECT public.cancel_shipment($1::uuid) AS r`, [shipmentId])).rows[0].r)
const progress = async (conn, offerId, status) =>
  (await conn.query(`SELECT * FROM public.persist_driver_job_offer_progress($1::uuid, $2, '{}'::jsonb)`, [offerId, status])).rows[0]

function acceptOutcome(settled) {
  if (settled.status === 'fulfilled') return { kind: 'ok', label: 'accepted' }
  const message = firstLine(settled.reason)
  if (ACCEPT_REFUSALS.has(message)) return { kind: 'refused', label: `refused(${message})` }
  return { kind: 'unexpected', label: `UNEXPECTED(${message})` }
}

/** Fires two calls at the same moment; 0-3 ms jitter on one randomly chosen side. */
async function fireTogether(runA, runB) {
  const jitterMs = Math.floor(Math.random() * 4)
  const jitterOnA = Math.random() < 0.5
  const delayed = (run, isDelayed) => async () => {
    if (isDelayed && jitterMs > 0) await sleep(jitterMs)
    return run()
  }
  return Promise.allSettled([delayed(runA, jitterOnA)(), delayed(runB, !jitterOnA)()])
}

async function runScenario(id, title, iterate) {
  const distribution = new Map()
  const violations = []
  for (let i = 0; i < ITERATIONS; i++) {
    const conns = []
    const open = async (userId) => {
      const conn = await s.connect(userId)
      // Warm-up round trip so both backends are ready before the race.
      await conn.query('SELECT 1')
      conns.push(conn)
      return conn
    }
    try {
      const { label, violations: found } = await iterate(open)
      distribution.set(label, (distribution.get(label) ?? 0) + 1)
      for (const message of found) violations.push({ iteration: i + 1, message })
    } catch (error) {
      violations.push({ iteration: i + 1, message: `harness error: ${firstLine(error)}` })
    } finally {
      await Promise.allSettled(conns.map((conn) => conn.close()))
    }
  }
  const pass = violations.length === 0
  console.log(`\n[${id}] ${title}`)
  console.log(`  iterations: ${ITERATIONS}`)
  console.log('  distribution:')
  for (const [label, count] of [...distribution.entries()].sort((x, y) => y[1] - x[1])) {
    console.log(`    ${String(count).padStart(5)}  ${label}`)
  }
  console.log(`  invariant violations: ${violations.length}`)
  for (const v of violations.slice(0, 5)) console.log(`    - iteration ${v.iteration}: ${v.message}`)
  if (violations.length > 5) console.log(`    ... ${violations.length - 5} more`)
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${id}`)
  return { id, title, pass }
}

// ---------------------------------------------------------------------------
// S1: two drivers accept the same shipment at once
// ---------------------------------------------------------------------------
async function s1(open) {
  const v = []
  const [d1, d2, d3] = [await freshDriver(), await freshDriver(), await freshDriver()]
  const shipmentId = await freshShipment()
  const o1 = await pendingOffer(shipmentId, d1.driverId)
  const o2 = await pendingOffer(shipmentId, d2.driverId)
  await pendingOffer(shipmentId, d3.driverId)
  const c1 = await open(d1.userId)
  const c2 = await open(d2.userId)

  const [r1, r2] = await fireTogether(() => accept(c1, o1), () => accept(c2, o2))
  const a = acceptOutcome(r1)
  const b = acceptOutcome(r2)
  for (const o of [a, b]) if (o.kind === 'unexpected') v.push(`unexpected error ${o.label}`)
  const wins = [a, b].filter((o) => o.kind === 'ok').length
  if (wins !== 1) v.push(`expected exactly one winning accept, got ${wins} (A:${a.label} B:${b.label})`)

  const offers = await offersOf(shipmentId)
  const taken = offers.filter((o) => o.status === 'accepted')
  if (taken.length !== 1) v.push(`expected one accepted offer, got ${taken.length}`)
  const others = offers.filter((o) => o.status !== 'accepted')
  const notClosed = others.filter((o) => o.status !== 'cancelled')
  if (notClosed.length) v.push(`other offers not cancelled: ${JSON.stringify(notClosed.map((o) => o.status))}`)

  if (wins === 1) {
    const winner = a.kind === 'ok' ? { d: d1, o: o1 } : { d: d2, o: o2 }
    const loser = a.kind === 'ok' ? d2 : d1
    if ((await activeJobOf(winner.d.driverId)) !== winner.o) v.push('winner does not hold the offer as active job')
    if ((await activeJobOf(loser.driverId)) !== null) v.push('loser was given an active job')
    if (taken.length === 1 && taken[0].id !== winner.o) v.push('accepted offer is not the winner\'s')
  }
  if ((await activeJobOf(d3.driverId)) !== null) v.push('bystander driver was given an active job')
  if ((await shipmentStatus(shipmentId)) !== 'pending') v.push('shipment status changed on accept')

  const winnerSide = a.kind === 'ok' ? 'A' : b.kind === 'ok' ? 'B' : 'none'
  const loser = a.kind === 'ok' ? b : a
  return { label: `winner=${winnerSide}, loser=${loser.label}`, violations: v }
}

// ---------------------------------------------------------------------------
// S2: cancel races accept
// ---------------------------------------------------------------------------
async function s2(open) {
  const v = []
  const d = await freshDriver()
  const other = await freshDriver()
  const shipmentId = await freshShipment()
  const offerId = await pendingOffer(shipmentId, d.driverId)
  await pendingOffer(shipmentId, other.driverId)
  const cc = await open(customerUserId)
  const cd = await open(d.userId)

  const [rc, ra] = await fireTogether(() => cancel(cc, shipmentId), () => accept(cd, offerId))
  let cancelLabel
  if (rc.status === 'rejected') {
    cancelLabel = `UNEXPECTED(${firstLine(rc.reason)})`
    v.push(`cancel raised: ${firstLine(rc.reason)}`)
  } else if (!(rc.value.ok === true && rc.value.state === 'cancelled')) {
    cancelLabel = `cancel=${JSON.stringify(rc.value)}`
    v.push(`cancel did not cancel: ${JSON.stringify(rc.value)}`)
  } else {
    cancelLabel = 'cancelled'
  }
  const a = acceptOutcome(ra)
  if (a.kind === 'unexpected') v.push(`accept: ${a.label}`)

  if ((await shipmentStatus(shipmentId)) !== 'cancelled') v.push('shipment not cancelled')
  const live = (await offersOf(shipmentId)).filter((o) => ['pending', 'accepted'].includes(o.status))
  if (live.length) v.push(`live offers left on a cancelled shipment: ${JSON.stringify(live.map((o) => o.status))}`)
  if ((await activeJobOf(d.driverId)) !== null) v.push('driver kept an active job on a cancelled shipment')
  if ((await activeJobOf(other.driverId)) !== null) v.push('other driver has an active job')

  return { label: `cancel=${cancelLabel}, accept=${a.label}`, violations: v }
}

// ---------------------------------------------------------------------------
// S3: cancel races the accepted driver's pickup step
// ---------------------------------------------------------------------------
async function s3(open) {
  const v = []
  const d = await freshDriver()
  const shipmentId = await freshShipment()
  const offerId = await pendingOffer(shipmentId, d.driverId)
  const cd = await open(d.userId)
  await accept(cd, offerId)
  const cc = await open(customerUserId)

  const [rc, rp] = await fireTogether(() => cancel(cc, shipmentId), () => progress(cd, offerId, 'pickup_arrived'))
  if (rc.status === 'rejected') v.push(`cancel raised: ${firstLine(rc.reason)}`)
  if (rp.status === 'rejected') v.push(`progress raised: ${firstLine(rp.reason)}`)
  if (v.length) return { label: 'UNEXPECTED', violations: v }

  const c = rc.value
  const p = rp.value
  const status = await shipmentStatus(shipmentId)
  const offer = (await offersOf(shipmentId)).find((o) => o.id === offerId)
  const active = await activeJobOf(d.driverId)

  let label
  if (c.ok === false && c.error === 'trip_started') {
    label = 'pickup won (cancel refused: trip_started)'
    if (p.result_code !== 'OK' || p.status !== 'pickup_arrived') v.push(`pickup reply ${JSON.stringify(p)}`)
    if (status !== 'pending') v.push(`shipment ${status}, expected pending`)
    if (offer.status !== 'pickup_arrived') v.push(`offer ${offer.status}, expected pickup_arrived`)
    if (active !== offerId) v.push('driver lost the active job though the trip continues')
  } else if (c.ok === true && c.state === 'cancelled') {
    label = 'cancel won (step replied SHIPMENT_CANCELLED)'
    if (p.result_code !== 'SHIPMENT_CANCELLED' || p.status !== 'cancelled') v.push(`step reply ${JSON.stringify(p)}`)
    if (status !== 'cancelled') v.push(`shipment ${status}, expected cancelled`)
    if (offer.status !== 'cancelled') v.push(`offer ${offer.status}, expected cancelled`)
    if (active !== null) v.push('driver kept an active job on a cancelled shipment')
  } else {
    label = `cancel=${JSON.stringify(c)}`
    v.push(`unexpected cancel reply ${JSON.stringify(c)}`)
  }
  return { label, violations: v }
}

async function main() {
  s = await startServer('shiplife')
  try {
    console.log(`PostgreSQL ${s.version}; ${s.files} migrations replayed`)
    console.log(`iterations per scenario: ${ITERATIONS}${process.env.RACE_ITERATIONS ? ' (RACE_ITERATIONS)' : ' (default)'}`)
    customerUserId = await createUser('race-customer')

    const results = []
    results.push(await runScenario('S1', 'two drivers accept the same shipment at once', s1))
    results.push(await runScenario('S2', 'customer cancel races a driver accept', s2))
    results.push(await runScenario('S3', 'customer cancel races the accepted driver reaching pickup', s3))

    const failed = results.filter((r) => !r.pass)
    console.log('\n=== summary ===')
    for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.id}  ${r.title}`)
    console.log(`${results.length - failed.length}/${results.length} scenarios passed`)
    return failed.length === 0
  } finally {
    await s.stop().catch((error) => console.error('WARNING: server stop failed:', firstLine(error)))
  }
}

let ok = false
try {
  ok = await main()
} catch (error) {
  console.error('FAIL: harness error:', firstLine(error))
  ok = false
}
process.exit(ok ? 0 : 1)
