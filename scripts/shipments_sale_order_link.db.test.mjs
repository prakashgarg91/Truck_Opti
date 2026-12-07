#!/usr/bin/env node
/**
 * BOOK-1 (gap audit, booking.md): booking from the Packing page sends shipments.sale_order_id, but no migration
 * defined that column, so PostgREST refused every Packing booking. This battery proves the additive migration
 * 20261210010000_shipments_sale_order_link.sql.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the full supabase/migrations chain
 * and runs the insert the way PostgREST does per request: `SET ROLE authenticated` with `request.jwt.claims`.
 *
 * Contract under test:
 *   - shipments.sale_order_id exists, is a nullable uuid, references sale_orders(id) ON DELETE SET NULL, and has an
 *     index.
 *   - The owner can insert a shipment with the exact column set PackingPage.handleBookTruckSubmit sends, with the
 *     sale_order_id of their own sale order, and read it back (RLS and grants still allow it).
 *   - The owner can insert with sale_order_id NULL (Packing without a linked order).
 *   - An unknown sale order id is refused by the foreign key.
 *   - A user cannot link their shipment to another user's sale order.
 *   - Deleting the sale order keeps the shipment and clears the link.
 *   - When the driver's trip is delivered (job_offers -> 'delivered', the OTP delivery path), the linked sale order
 *     moves to 'delivered' (20261212031000_sale_order_delivered_on_trip.sql). A cancelled shipment or a cancelled
 *     sale order is never moved, and an unlinked shipment touches no sale order.
 *   - A sale order that needs more than one truck: a booking that carried only part of it
 *     (shipments.sale_order_partial = true) never delivers the order, and with several full bookings the order is
 *     delivered only once every linked shipment is delivered or cancelled. The owner can mark it delivered by hand.
 *
 * Evidence class: local DB only (PGlite, single session). No hosted PostgREST behaviour.
 *
 * Usage:  node scripts/shipments_sale_order_link.db.test.mjs   (from the repo root)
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

async function asUser(userId, sql, params = []) {
  await actAs(userId)
  try {
    return await db.query(sql, params)
  } finally {
    await actAsService()
  }
}

async function su(sql, params = []) {
  await actAsService()
  return db.query(sql, params)
}

async function createUser(tag) {
  const id = uid()
  const email = `${tag}-${seq}@example.com`
  await su(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, '{}'::jsonb)`, [id, email])
  await su(`INSERT INTO public.users (id, email) VALUES ($1, $2)`, [id, email])
  return id
}

/** The owner creates their own sale order through RLS, as SaleOrdersPage does. */
async function createSaleOrder(userId) {
  const r = await asUser(
    userId,
    `INSERT INTO public.sale_orders (user_id, order_number, status) VALUES ($1, $2, 'pending') RETURNING id`,
    [userId, `SO-${++seq}`]
  )
  return r.rows[0].id
}

async function truckId() {
  return (await su(`SELECT id FROM public.trucks ORDER BY name LIMIT 1`)).rows[0].id
}

// Exactly the column set PackingPage.handleBookTruckSubmit sends to shipmentsSupabaseApi.create.
const PACKING_INSERT = `
  INSERT INTO public.shipments
    (shipment_id, customer_id, created_by, truck_id, origin, destination, status, total_weight, total_volume,
     estimated_cost, driver_name, driver_phone, vehicle_number, latitude, longitude, sale_order_id)
  VALUES ($1, NULL, $2, $3, 'Delhi', 'Jaipur', 'pending', 120, 1.5, 4500, NULL, NULL, NULL, NULL, NULL, $4)
  RETURNING id, sale_order_id`

// NewShipmentPage booking from a packing plan where some items did not fit: the shipment carries part of the order.
const PARTIAL_INSERT = `
  INSERT INTO public.shipments
    (shipment_id, customer_id, created_by, truck_id, origin, destination, status, total_weight, total_volume,
     estimated_cost, sale_order_id, sale_order_partial)
  VALUES ($1, NULL, $2, $3, 'Delhi', 'Jaipur', 'pending', 120, 1.5, NULL, $4, true)
  RETURNING id, sale_order_id, sale_order_partial`

let ownerA, ownerB

async function createDriver(tag) {
  const userId = await createUser(`${tag}-drv`)
  const driverId = uid()
  await su(
    `INSERT INTO public.drivers (id, user_id, full_name, phone, vehicle_type, status, is_online, pan_number)
     VALUES ($1, $2, $3, $4, 'eicher_14ft', 'approved', true, 'ABCDE1234F')`,
    [driverId, userId, `${tag} Driver`, `9${String(seq).padStart(9, '0')}`]
  )
  return driverId
}

/** A Packing booking linked to `saleOrderId`, taken by a driver: returns the shipment and offer ids. */
async function bookedTrip(owner, saleOrderId, { cancelled = false, partial = false } = {}) {
  const r = partial
    ? await asUser(owner, PARTIAL_INSERT, [`SHP-T-${++seq}`, owner, await truckId(), saleOrderId])
    : await asUser(owner, PACKING_INSERT, [`SHP-T-${++seq}`, owner, await truckId(), saleOrderId])
  const shipmentId = r.rows[0].id
  if (cancelled) await su(`UPDATE public.shipments SET status = 'cancelled' WHERE id = $1`, [shipmentId])
  const offerId = uid()
  const driverId = await createDriver(`so-t${seq}`)
  await su(
    `INSERT INTO public.job_offers (id, shipment_id, driver_id, expires_at, status)
     VALUES ($1, $2, $3, now() + interval '1 hour', 'in_transit')`,
    [offerId, shipmentId, driverId]
  )
  if (!cancelled) await su(`UPDATE public.shipments SET status = 'in_transit' WHERE id = $1`, [shipmentId])
  return { shipmentId, offerId }
}

const saleOrderStatus = async (id) =>
  (await su(`SELECT status FROM public.sale_orders WHERE id = $1`, [id])).rows[0].status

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

  ownerA = await createUser('so-owner-a')
  ownerB = await createUser('so-owner-b')

  await testCase('SO01. shipments.sale_order_id is a nullable uuid with an ON DELETE SET NULL FK to sale_orders(id) and an index', async () => {
    const col = (
      await su(
        `SELECT data_type, is_nullable FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'shipments' AND column_name = 'sale_order_id'`
      )
    ).rows[0]
    expect(col, 'column shipments.sale_order_id is missing')
    expect(col.data_type === 'uuid' && col.is_nullable === 'YES', `column shape ${JSON.stringify(col)}`)

    const fk = (
      await su(
        `SELECT confrelid::regclass::text AS ref, confdeltype
         FROM pg_constraint
         WHERE conrelid = 'public.shipments'::regclass AND contype = 'f'
           AND conkey = ARRAY[(SELECT attnum FROM pg_attribute
                               WHERE attrelid = 'public.shipments'::regclass AND attname = 'sale_order_id')]::int2[]`
      )
    ).rows
    expect(fk.length === 1, `expected one FK on sale_order_id, got ${fk.length}`)
    expect(fk[0].ref === 'sale_orders' && fk[0].confdeltype === 'n', `FK ${JSON.stringify(fk[0])}`)

    const idx = (
      await su(`SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'shipments'
                AND indexdef LIKE '%(sale_order_id)%'`)
    ).rows
    expect(idx.length >= 1, 'no index on shipments(sale_order_id)')
  })

  await testCase('SO02. the owner books from Packing with their own sale order linked (exact PackingPage payload) and reads it back', async () => {
    const so = await createSaleOrder(ownerA)
    const r = await asUser(ownerA, PACKING_INSERT, [`SHP-A-${seq}`, ownerA, await truckId(), so])
    expect(r.rows.length === 1 && r.rows[0].sale_order_id === so, `insert ${JSON.stringify(r.rows)}`)
    const back = await asUser(ownerA, `SELECT sale_order_id FROM public.shipments WHERE id = $1`, [r.rows[0].id])
    expect(back.rows.length === 1 && back.rows[0].sale_order_id === so, 'owner cannot read the link back')
  })

  await testCase('SO03. the owner books from Packing with no sale order (sale_order_id NULL)', async () => {
    const r = await asUser(ownerA, PACKING_INSERT, [`SHP-A-${++seq}`, ownerA, await truckId(), null])
    expect(r.rows.length === 1 && r.rows[0].sale_order_id === null, `insert ${JSON.stringify(r.rows)}`)
  })

  await testCase('SO04. an unknown sale order id is refused by the foreign key', async () => {
    await expectRaises(
      asUser(ownerA, PACKING_INSERT, [`SHP-A-${++seq}`, ownerA, await truckId(), uid()]),
      'foreign key'
    )
  })

  await testCase("SO05. a user cannot link their shipment to another user's sale order", async () => {
    const soA = await createSaleOrder(ownerA)
    await expectRaises(
      asUser(ownerB, PACKING_INSERT, [`SHP-B-${++seq}`, ownerB, await truckId(), soA]),
      'sale_order_not_owned'
    )
    const own = await asUser(ownerB, PACKING_INSERT, [`SHP-B-${++seq}`, ownerB, await truckId(), null])
    await expectRaises(
      asUser(ownerB, `UPDATE public.shipments SET sale_order_id = $1 WHERE id = $2`, [soA, own.rows[0].id]),
      'sale_order_not_owned'
    )
  })

  await testCase('SO06. deleting the sale order keeps the shipment and clears the link', async () => {
    const so = await createSaleOrder(ownerA)
    const r = await asUser(ownerA, PACKING_INSERT, [`SHP-A-${++seq}`, ownerA, await truckId(), so])
    await asUser(ownerA, `DELETE FROM public.sale_orders WHERE id = $1`, [so])
    const after = (await su(`SELECT id, sale_order_id FROM public.shipments WHERE id = $1`, [r.rows[0].id])).rows
    expect(after.length === 1 && after[0].sale_order_id === null, `after delete ${JSON.stringify(after)}`)
  })

  await testCase('SO07. the OTP-delivered trip moves the linked sale order to delivered', async () => {
    const so = await createSaleOrder(ownerA)
    await asUser(ownerA, `UPDATE public.sale_orders SET status = 'processing' WHERE id = $1`, [so])
    const t = await bookedTrip(ownerA, so)
    await su(`UPDATE public.job_offers SET status = 'delivered', delivered_at = now() WHERE id = $1`, [t.offerId])
    const ship = (await su(`SELECT status FROM public.shipments WHERE id = $1`, [t.shipmentId])).rows[0].status
    expect(ship === 'delivered', `shipment ${ship}`)
    const st = await saleOrderStatus(so)
    expect(st === 'delivered', `sale order status ${st}`)
  })

  await testCase('SO08. a cancelled sale order stays cancelled when its trip is delivered', async () => {
    const so = await createSaleOrder(ownerA)
    const t = await bookedTrip(ownerA, so)
    await su(`UPDATE public.sale_orders SET status = 'cancelled' WHERE id = $1`, [so])
    await su(`UPDATE public.job_offers SET status = 'delivered', delivered_at = now() WHERE id = $1`, [t.offerId])
    const st = await saleOrderStatus(so)
    expect(st === 'cancelled', `sale order status ${st}`)
  })

  await testCase('SO09. a cancelled shipment does not move its sale order when a stale offer is delivered', async () => {
    const so = await createSaleOrder(ownerA)
    await asUser(ownerA, `UPDATE public.sale_orders SET status = 'processing' WHERE id = $1`, [so])
    const t = await bookedTrip(ownerA, so, { cancelled: true })
    await su(`UPDATE public.job_offers SET status = 'delivered', delivered_at = now() WHERE id = $1`, [t.offerId])
    const st = await saleOrderStatus(so)
    expect(st === 'processing', `sale order status ${st}`)
  })

  const deliverTrip = (offerId) =>
    su(`UPDATE public.job_offers SET status = 'delivered', delivered_at = now() WHERE id = $1`, [offerId])

  async function processingSaleOrder(owner) {
    const so = await createSaleOrder(owner)
    await asUser(owner, `UPDATE public.sale_orders SET status = 'processing' WHERE id = $1`, [so])
    return so
  }

  await testCase('SO10. shipments.sale_order_partial is boolean NOT NULL DEFAULT false (a plain booking is a full one)', async () => {
    const col = (
      await su(
        `SELECT data_type, is_nullable, column_default FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'shipments' AND column_name = 'sale_order_partial'`
      )
    ).rows[0]
    expect(col, 'column shipments.sale_order_partial is missing')
    expect(col.data_type === 'boolean' && col.is_nullable === 'NO' && col.column_default === 'false', `column shape ${JSON.stringify(col)}`)
    const so = await createSaleOrder(ownerA)
    const r = await asUser(ownerA, PACKING_INSERT, [`SHP-A-${++seq}`, ownerA, await truckId(), so])
    const flag = (await su(`SELECT sale_order_partial FROM public.shipments WHERE id = $1`, [r.rows[0].id])).rows[0]
    expect(flag.sale_order_partial === false, `default ${JSON.stringify(flag)}`)
  })

  await testCase('SO11. a full booking, delivered, delivers the sale order', async () => {
    const so = await processingSaleOrder(ownerA)
    const t = await bookedTrip(ownerA, so)
    await deliverTrip(t.offerId)
    const st = await saleOrderStatus(so)
    expect(st === 'delivered', `sale order status ${st}`)
  })

  await testCase('SO12. a partial booking (items left over), delivered, leaves the sale order unchanged', async () => {
    const so = await processingSaleOrder(ownerA)
    const t = await bookedTrip(ownerA, so, { partial: true })
    const flag = (await su(`SELECT sale_order_partial FROM public.shipments WHERE id = $1`, [t.shipmentId])).rows[0]
    expect(flag.sale_order_partial === true, `owner insert did not keep the flag ${JSON.stringify(flag)}`)
    await deliverTrip(t.offerId)
    const ship = (await su(`SELECT status FROM public.shipments WHERE id = $1`, [t.shipmentId])).rows[0].status
    expect(ship === 'delivered', `shipment ${ship}`)
    const st = await saleOrderStatus(so)
    expect(st === 'processing', `sale order status ${st}`)
  })

  await testCase('SO13. two full bookings: one delivered leaves the order unchanged, both delivered delivers it', async () => {
    const so = await processingSaleOrder(ownerA)
    const t1 = await bookedTrip(ownerA, so)
    const t2 = await bookedTrip(ownerA, so)
    await deliverTrip(t1.offerId)
    const mid = await saleOrderStatus(so)
    expect(mid === 'processing', `after the first delivery the sale order is ${mid}`)
    await deliverTrip(t2.offerId)
    const end = await saleOrderStatus(so)
    expect(end === 'delivered', `after both deliveries the sale order is ${end}`)
  })

  await testCase('SO14. a full booking delivered beside a cancelled one delivers the order; a partial sibling blocks it', async () => {
    const so = await processingSaleOrder(ownerA)
    await bookedTrip(ownerA, so, { cancelled: true })
    const t = await bookedTrip(ownerA, so)
    await deliverTrip(t.offerId)
    const st = await saleOrderStatus(so)
    expect(st === 'delivered', `with a cancelled sibling the sale order is ${st}`)

    const so2 = await processingSaleOrder(ownerA)
    const p = await bookedTrip(ownerA, so2, { partial: true })
    await deliverTrip(p.offerId)
    const f = await bookedTrip(ownerA, so2)
    await deliverTrip(f.offerId)
    const st2 = await saleOrderStatus(so2)
    expect(st2 === 'processing', `with a delivered partial sibling the sale order is ${st2}`)
  })

  await testCase("SO15. the owner can mark their sale order delivered by hand (SaleOrdersPage); another user cannot", async () => {
    const so = await processingSaleOrder(ownerA)
    const other = await asUser(ownerB, `UPDATE public.sale_orders SET status = 'delivered' WHERE id = $1 RETURNING id`, [so])
    expect(other.rows.length === 0, 'another user updated the sale order')
    expect((await saleOrderStatus(so)) === 'processing', 'status changed by another user')
    const own = await asUser(ownerA, `UPDATE public.sale_orders SET status = 'delivered' WHERE id = $1 RETURNING status`, [so])
    expect(own.rows.length === 1 && own.rows[0].status === 'delivered', `owner update ${JSON.stringify(own.rows)}`)
  })

  const failed = results.filter((r) => !r.pass)
  console.log(`\n${results.length - failed.length}/${results.length} cases passed`)
  if (failed.length) {
    console.log('FAILED:', failed.map((f) => f.name).join('; '))
    process.exit(1)
  }
}

main().catch((error) => {
  console.error('FAIL:', firstLine(error))
  process.exit(1)
})
