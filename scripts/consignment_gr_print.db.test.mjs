#!/usr/bin/env node
/**
 * OPS-11: printable GR/LR (bilty) — PGlite battery for agency_consignment_gr_print.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the full
 * supabase/migrations chain and calls the RPC the way PostgREST does: `SET ROLE authenticated`
 * with `request.jwt.claims`.
 *
 * Contract under test:
 *   - The owner, dispatcher and fleet manager read everything the GR prints in one call: transporter,
 *     GR number and date, consignor (client and order reference, pickup sites), consignee name and
 *     drop sites, goods invoices, carton lines, freight terms and COD, and the vehicle number and
 *     driver of each linked job (job truck first, else the load plan's truck). A cancelled job is left out.
 *   - With no linked job the vehicle list is empty.
 *   - Finance and viewer get forbidden_scope; another agency gets not_found; anon cannot call it.
 *   - It never returns the QR token, tracking token, delivery code, consignee phone or driver phone.
 *
 * Evidence class: local DB only (PGlite, single session). No hosted PostgREST behaviour.
 *
 * Usage:  node scripts/consignment_gr_print.db.test.mjs   (from the repo root)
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

async function seedDriver(tag, status = 'approved') {
  const userId = await createUser(tag)
  const driverId = uid()
  await su(
    `INSERT INTO public.drivers (id, user_id, full_name, phone, vehicle_type, status, is_online, pan_number)
     VALUES ($1, $2, $3, $4, 'eicher_14ft', $5, true, 'ABCDE1234F')`,
    [driverId, userId, `${tag} Driver`, `9${String(seq).padStart(9, '0')}`, status]
  )
  return { userId, driverId }
}

/** Active employment at the agency: the job guard refuses a driver the agency does not employ. */
async function employDriver(agencyId, driverId, tag) {
  await su(
    `INSERT INTO public.agency_driver_employment (id, agency_id, driver_id, licence_number, licence_class, licence_expiry, status)
     VALUES ($1, $2, $3, $4, 'HGV', '2030-01-01', 'active')`,
    [uid(), agencyId, driverId, `DL-${tag}-${seq}`]
  )
}

/** Agreement, one pickup and one drop site (named so the route labels can be checked). */
async function seedRoute(agencyId) {
  const agr = uid()
  await su(
    `INSERT INTO public.agency_client_agreements (id, agency_id, client_name, status, idempotency_key)
     VALUES ($1, $2, 'Acme Cement', 'active', $3)`,
    [agr, agencyId, nx('dlv-agr')]
  )
  const mk = async (kind, label, city) => {
    const id = uid()
    await su(
      `INSERT INTO public.agency_client_sites
         (id, agency_id, agreement_id, site_kind, label, address_line, city, state, pincode, status, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, '1 Test Road', $6, 'Maharashtra', '411001', 'active', $7)`,
      [id, agencyId, agr, kind, label, city, nx('dlv-site')]
    )
    return id
  }
  return { agr, pickup: await mk('ship_to', 'Okhla Warehouse', 'Delhi'), drop: await mk('ship_to', 'Pune Depot', 'Pune') }
}

/** One trip: shipment, agency job with the driver, the driver's offer, a load plan load with its job link. */
async function seedTrip(agencyId, route, driverId, offerStatus = 'accepted', tag = 'trip') {
  const shipmentId = uid()
  await su(
    `INSERT INTO public.shipments
       (id, shipment_id, origin, destination, status, total_weight, estimated_cost,
        vehicle_type, pickup_date, goods_description, estimated_value)
     VALUES ($1, $2, 'Okhla Warehouse', 'Pune Depot', 'pending', 1000, 18500, 'eicher_14ft', '2026-12-10', 'Cement', 75000)`,
    [shipmentId, `DLV-${tag}-${++seq}-${Date.now()}`]
  )
  const jobId = uid()
  await su(
    `INSERT INTO public.agency_jobs (id, agency_id, shipment_id, fare, status, driver_id)
     VALUES ($1, $2, $3, 15000, 'in_transit', $4)`,
    [jobId, agencyId, shipmentId, driverId]
  )
  const offerId = uid()
  await su(
    `INSERT INTO public.job_offers (id, shipment_id, driver_id, expires_at, status, agency_job_id)
     VALUES ($1, $2, $3, NOW() + interval '1 hour', $4, $5)`,
    [offerId, shipmentId, driverId, offerStatus, jobId]
  )
  const truckId = uid()
  await su(
    `INSERT INTO public.agency_trucks (id, agency_id, vehicle_type, rc_number, payload_kg)
     VALUES ($1, $2, 'eicher_14ft', $3, 1000)`,
    [truckId, agencyId, nx('DL01-DLV')]
  )
  const planId = uid()
  await su(
    `INSERT INTO public.agency_load_plans (id, agency_id, name, status, plan_version, version, idempotency_key)
     VALUES ($1, $2, $3, 'draft', 1, 1, $4)`,
    [planId, agencyId, nx('DLV plan'), nx('dlv-plan')]
  )
  const loadId = uid()
  await su(
    `INSERT INTO public.agency_load_plan_loads (id, plan_id, agency_id, truck_id, total_kg, utilization_pct)
     VALUES ($1, $2, $3, $4, 1000, 100)`,
    [loadId, planId, agencyId, truckId]
  )
  await su(
    `INSERT INTO public.agency_load_plan_jobs (load_id, plan_id, agency_id, agency_job_id, shipment_id)
     VALUES ($1, $2, $3, $4, $5)`,
    [loadId, planId, agencyId, jobId, shipmentId]
  )
  return { jobId, offerId, loadId, planId, agencyId, route, driverId }
}

/** A consignment (LR) on the trip: one order with one line in the trip's load, a pickup and drop site. */
async function attachConsignment(trip, status = 'in_transit') {
  const orderId = uid()
  await su(
    `INSERT INTO public.agency_orders (id, agency_id, agreement_id, client_order_ref, status, version)
     VALUES ($1, $2, $3, $4, 'planned', 1)`,
    [orderId, trip.agencyId, trip.route.agr, nx('DLV-ORD')]
  )
  const lineId = uid()
  await su(
    `INSERT INTO public.agency_order_lines
       (id, agency_id, order_id, line_no, sku, description, quantity, unit, weight_per_unit_kg, length_m, width_m, height_m,
        pickup_site_id, drop_site_id, pickup_from, pickup_to, delivery_from, delivery_to)
     VALUES ($1, $2, $3, 1, 'SKU-DLV', 'Cement bags', 40, 'kg', 25, 1, 1, 1, $4, $5,
             '2026-12-10T04:30:00Z', '2026-12-10T08:30:00Z', '2026-12-11T04:30:00Z', '2026-12-11T12:30:00Z')`,
    [lineId, trip.agencyId, orderId, trip.route.pickup, trip.route.drop]
  )
  await su(
    `INSERT INTO public.agency_load_plan_lines (load_id, plan_id, agency_id, order_line_id, quantity)
     VALUES ($1, $2, $3, $4, 40)`,
    [trip.loadId, trip.planId, trip.agencyId, lineId]
  )
  const id = uid()
  const gr = `DLV/2026-27/${String(seq).padStart(6, '0')}`
  await su(
    `INSERT INTO public.agency_consignments (id, agency_id, order_id, gr_number, status, qr_token, idempotency_key)
     VALUES ($1, $2, $3, $4, 'created', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), $5)`,
    [id, trip.agencyId, orderId, gr, nx('dlv-con')]
  )
  if (status !== 'created') {
    await su(`UPDATE public.agency_consignments SET status = $2 WHERE id = $1`, [id, status])
  }
  return { id, gr }
}

const printAs = async (userId, consignmentId) =>
  (await asUser(userId, `SELECT public.agency_consignment_gr_print($1::uuid) AS r`, [consignmentId])).rows[0].r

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

  const driver = await seedDriver('ramesh')
  await employDriver(agencyA, driver.driverId, 'ramesh')
  const route = await seedRoute(agencyA)
  const trip = await seedTrip(agencyA, route, driver.driverId)
  const c1 = await attachConsignment(trip, 'created')
  await su(
    `UPDATE public.agency_consignments
        SET consignee_name = 'Pune Depot Stores', consignee_phone = '+919811122233',
            freight_terms = 'to_pay', cod_amount_paise = 1250000
      WHERE id = $1`,
    [c1.id]
  )
  await su(
    `INSERT INTO public.agency_consignment_goods_invoices
       (consignment_id, agency_id, position, invoice_number, invoice_date, invoice_value, eway_bill_number, packages)
     VALUES ($1, $2, 1, 'INV-501', '2026-12-09', 75000, '331000000001', 40)`,
    [c1.id, agencyA]
  )
  await su(
    `INSERT INTO public.agency_consignment_cartons (consignment_id, agency_id, position, description, carton_count, weight_kg)
     VALUES ($1, $2, 1, 'Cement bags', 40, 25)`,
    [c1.id, agencyA]
  )
  const truck = (await su(`SELECT rc_number FROM public.agency_trucks t JOIN public.agency_load_plan_loads l ON l.truck_id = t.id WHERE l.id = $1`, [trip.loadId])).rows[0]
  const tokens = (await su(`SELECT qr_token, tracking_token, delivery_code FROM public.agency_consignments WHERE id = $1`, [c1.id])).rows[0]

  await testCase('G1. the dispatcher reads everything the GR prints, with the vehicle and driver of the linked job', async () => {
    const r = await printAs(dispatcherA, c1.id)
    expect(r.ok === true, JSON.stringify(r))
    expect(r.gr_number === c1.gr && r.status === 'created' && typeof r.created_at === 'string', 'header')
    expect(r.agency.company_name === 'Alpha Transport Pvt Ltd' && r.agency.city === 'Delhi' && typeof r.agency.gstin === 'string', JSON.stringify(r.agency))
    expect(r.consignor.client_name === 'Acme Cement' && r.consignor.client_order_ref.startsWith('DLV-ORD'), JSON.stringify(r.consignor))
    expect(r.consignee_name === 'Pune Depot Stores', 'consignee')
    expect(r.pickups.length === 1 && r.pickups[0].label === 'Okhla Warehouse' && r.pickups[0].address === '1 Test Road', JSON.stringify(r.pickups))
    expect(r.drops.length === 1 && r.drops[0].label === 'Pune Depot' && r.drops[0].pincode === '411001', JSON.stringify(r.drops))
    expect(r.invoices.length === 1 && r.invoices[0].invoice_number === 'INV-501' && Number(r.invoices[0].invoice_value) === 75000, JSON.stringify(r.invoices))
    expect(r.cartons.length === 1 && r.cartons[0].description === 'Cement bags' && r.cartons[0].carton_count === 40 && Number(r.cartons[0].weight_kg) === 25, JSON.stringify(r.cartons))
    expect(r.freight_terms === 'to_pay' && Number(r.cod_amount_paise) === 1250000, 'terms')
    expect(r.vehicles.length === 1, JSON.stringify(r.vehicles))
    expect(r.vehicles[0].vehicle_number === truck.rc_number && r.vehicles[0].driver_name === 'ramesh Driver', JSON.stringify(r.vehicles))
  })

  await testCase('G2. it never returns the QR token, tracking token, delivery code or any phone number', async () => {
    const text = JSON.stringify(await printAs(dispatcherA, c1.id))
    for (const secret of [tokens.qr_token, tokens.tracking_token, '9811122233']) {
      expect(!text.includes(secret), `leaked ${secret.slice(0, 6)}...`)
    }
    expect(!/delivery_code|qr_token|tracking_token|phone/.test(text), text)
    const driverPhone = (await su(`SELECT phone FROM public.drivers WHERE id = $1`, [driver.driverId])).rows[0].phone
    expect(!text.includes(driverPhone), 'driver phone leaked')
  })

  await testCase('G3. the owner and fleet manager may print; finance and viewer get forbidden_scope', async () => {
    expect((await printAs(ownerA, c1.id)).ok === true, 'owner')
    expect((await printAs(fleetA, c1.id)).ok === true, 'fleet manager')
    for (const u of [financeA, viewerA]) {
      const r = await printAs(u, c1.id)
      expect(r.ok === false && r.error === 'forbidden_scope', JSON.stringify(r))
    }
  })

  await testCase('G4. another agency gets not_found; anon cannot call it', async () => {
    const r = await printAs(dispatcherB, c1.id)
    expect(r.ok === false && r.error === 'not_found', JSON.stringify(r))
    await expectRaises(asAnon(`SELECT public.agency_consignment_gr_print($1::uuid)`, [c1.id]), 'permission denied')
  })

  await testCase('G5. the job truck is printed ahead of the load plan truck', async () => {
    const own = uid()
    await su(`INSERT INTO public.agency_trucks (id, agency_id, vehicle_type, rc_number, payload_kg) VALUES ($1, $2, 'tata_407', 'DL01AB1234', 2500)`, [own, agencyA])
    await su(`UPDATE public.agency_jobs SET truck_id = $2 WHERE id = $1`, [trip.jobId, own])
    const r = await printAs(dispatcherA, c1.id)
    expect(r.vehicles.length === 1 && r.vehicles[0].vehicle_number === 'DL01AB1234', JSON.stringify(r.vehicles))
  })

  await testCase('G6. a consignment with no linked job prints no vehicle; a cancelled job is left out', async () => {
    const lonely = await attachConsignment({ ...trip, loadId: trip.loadId }, 'created')
    await su(`DELETE FROM public.agency_load_plan_lines WHERE order_line_id IN (SELECT id FROM public.agency_order_lines WHERE order_id = (SELECT order_id FROM public.agency_consignments WHERE id = $1))`, [lonely.id])
    const r = await printAs(dispatcherA, lonely.id)
    expect(r.ok === true && Array.isArray(r.vehicles) && r.vehicles.length === 0, JSON.stringify(r.vehicles))
    expect(r.consignee_name === null && r.invoices.length === 0 && r.cartons.length === 0, JSON.stringify(r))
    await su(`UPDATE public.agency_jobs SET status = 'cancelled' WHERE id = $1`, [trip.jobId])
    const r2 = await printAs(dispatcherA, c1.id)
    expect(r2.ok === true && r2.vehicles.length === 0, JSON.stringify(r2.vehicles))
  })

  await testCase('G7. a suspended agency cannot print', async () => {
    await su(`UPDATE public.transport_agencies SET status = 'suspended' WHERE id = $1`, [agencyA])
    await expectRaises(printAs(dispatcherA, c1.id), 'Agency approval is required')
  })

  const failed = results.filter((r) => !r.pass)
  console.log(`\n${results.length - failed.length}/${results.length} cases passed`)
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('FATAL', error)
  process.exit(1)
})
