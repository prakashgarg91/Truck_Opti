/**
 * OPS-7: a job made from an approved load plan carries the freight the plan already shows.
 * PGlite battery on a real PostgreSQL engine with every migration applied.
 *
 * The server prices each load with the same rules as frontend/src/lib/loadFreight.ts: one client agreement,
 * one pickup site and one drop site per load; a rate for the truck's own type beats an any-vehicle rate;
 * a PIN match is tried before the place-name match; per_trip is the rate, per_tonne is rate x kg / 1000
 * (rounded to paise), per_km has no distance so the job stays unpriced. No rate is ever changed here.
 */
import { openFixture } from './_opsP1Fixture.mjs'

const F = await openFixture()
const { uid, next, expect, short, testCase, finish, su, callAs } = F

const owner = await F.createUser('lf-owner')
const agency = await F.createAgency(owner, 'LoadFare')
const dispatcher = await F.addStaff(agency, 'lf-dispatcher', 'dispatcher')

async function agreement(name) {
  const id = uid()
  await su(
    `INSERT INTO public.agency_client_agreements (id, agency_id, client_name, status, idempotency_key)
     VALUES ($1, $2, $3, 'active', $4)`,
    [id, agency, name, `lf-agr-${next()}`]
  )
  return id
}

async function site(agreementId, label, city, pincode) {
  const id = uid()
  await su(
    `INSERT INTO public.agency_client_sites
       (id, agency_id, agreement_id, site_kind, label, address_line, city, state, pincode, status, idempotency_key)
     VALUES ($1, $2, $3, 'ship_to', $4, '1 Test Road', $5, 'Maharashtra', $6, 'active', $7)`,
    [id, agency, agreementId, label, city, pincode, `lf-site-${next()}`]
  )
  return id
}

async function tariff(agreementId, { origin, destination, vehicle = null, basis = 'per_trip', amount, from = '2026-01-01', to = null,
  originPin = null, destinationPin = null }) {
  await su(
    `INSERT INTO public.agency_tariff_versions
       (id, agency_id, agreement_id, origin_label, origin_key, destination_label, destination_key,
        vehicle_type, vehicle_key, rate_basis, rate_amount, effective_from, effective_to, version_no, idempotency_key,
        origin_pincode, destination_pincode)
     VALUES ($1, $2, $3, $4, lower(btrim($4)), $5, lower(btrim($5)), $6, coalesce($6, '*'), $7, $8, $9, $10, $11, $12, $13, $14)`,
    [uid(), agency, agreementId, origin, destination, vehicle, basis, amount, from, to, next(), `lf-tar-${next()}`,
      originPin, destinationPin]
  )
}

/** One draft order with one line per [quantity, kg each, pickupSite, dropSite]. */
async function order(agreementId, lines) {
  const orderId = uid()
  await su(
    `INSERT INTO public.agency_orders (id, agency_id, agreement_id, batch_id, client_order_ref, status, version)
     VALUES ($1, $2, $3, NULL, $4, 'draft', 1)`,
    [orderId, agency, agreementId, `LF-ORD-${next()}`]
  )
  const ids = []
  let n = 0
  for (const [quantity, weight, pickup, drop] of lines) {
    n += 1
    const id = uid()
    await su(
      `INSERT INTO public.agency_order_lines
         (id, agency_id, order_id, line_no, sku, description, quantity, unit, weight_per_unit_kg, length_m, width_m, height_m,
          pickup_site_id, drop_site_id, pickup_from, pickup_to, delivery_from, delivery_to)
       VALUES ($1, $2, $3, $4, 'SKU-LF', 'Cement bags', $5, 'kg', $6, 1, 1, 1, $7, $8,
               '2026-12-10T04:30:00Z', '2026-12-10T08:30:00Z', '2026-12-11T04:30:00Z', '2026-12-11T12:30:00Z')`,
      [id, agency, orderId, n, quantity, weight, pickup, drop]
    )
    ids.push(id)
  }
  return ids
}

/** Saves and approves a one-load plan as the dispatcher; returns the job's fare (null when unpriced). */
async function approvedFare(truckId, pairs) {
  const payload = [{ truck_id: truckId, lines: pairs.map(([order_line_id, quantity]) => ({ order_line_id, quantity })) }]
  const saved = await callAs(dispatcher,
    `SELECT public.agency_load_plan_save($1::text, NULL::uuid, $2::jsonb, '[]'::jsonb, $3::text) AS r`,
    [`LF-plan-${next()}`, JSON.stringify(payload), `lf-key-${next()}`])
  expect(saved && saved.ok === true, `save refused: ${short(saved)}`)
  const approved = await callAs(dispatcher, `SELECT public.agency_load_plan_approve($1::uuid, 1) AS r`, [saved.plan_id])
  expect(approved && approved.ok === true && approved.jobs_created === 1, `approve: ${short(approved)}`)
  const row = (await su(`SELECT fare FROM public.agency_jobs WHERE id = $1`, [approved.job_ids[0]])).rows[0]
  return row.fare === null ? null : Number(row.fare)
}

const acme = await agreement('Acme Cement')
const okhla = await site(acme, 'Okhla Warehouse', 'Delhi', '110020')
const pune = await site(acme, 'Pune Depot', 'Pune', '411001')
const nashik = await site(acme, 'Nashik Yard', 'Nashik', '422001')
const surat = await site(acme, 'Surat Hub', 'Surat', '395003')
const kota = await site(acme, 'Kota Shed', 'Kota', '324001')

await tariff(acme, { origin: 'Delhi', destination: 'Pune', vehicle: 'eicher_14ft', amount: 42000 })
await tariff(acme, { origin: 'Delhi', destination: 'Pune', amount: 39000 })
await tariff(acme, { origin: 'Okhla Warehouse', destination: 'Nashik Yard', basis: 'per_tonne', amount: 2500 })
await tariff(acme, { origin: 'Delhi', destination: 'Surat', basis: 'per_km', amount: 55 })
await tariff(acme, { origin: 'Somewhere', destination: 'Elsewhere', amount: 30500, originPin: '110020', destinationPin: '324001' })
await tariff(acme, { origin: 'Delhi', destination: 'Kota', amount: 99999 })

await testCase('LF1. per-trip rate for the truck type becomes the job fare', async () => {
  const truck = await F.createTruck(agency, 9000)
  const [line] = await order(acme, [[40, 25, okhla, pune]])
  const fare = await approvedFare(truck, [[line, 40]])
  expect(fare === 42000, `fare ${fare}`)
})

await testCase('LF2. per-tonne rate is rate x load kg / 1000, rounded to paise', async () => {
  const truck = await F.createTruck(agency, 9000)
  const [line] = await order(acme, [[37, 33.3, okhla, nashik]])
  const fare = await approvedFare(truck, [[line, 37]])
  // 37 x 33.3 = 1232.1 kg -> 2500 x 1.2321 = 3080.25
  expect(fare === 3080.25, `fare ${fare}`)
})

await testCase('LF3. a PIN-code rate beats the place-name rate', async () => {
  const truck = await F.createTruck(agency, 9000)
  const [line] = await order(acme, [[10, 20, okhla, kota]])
  const fare = await approvedFare(truck, [[line, 10]])
  expect(fare === 30500, `fare ${fare}`)
})

await testCase('LF4. a per-km rate leaves the job unpriced', async () => {
  const truck = await F.createTruck(agency, 9000)
  const [line] = await order(acme, [[10, 20, okhla, surat]])
  const fare = await approvedFare(truck, [[line, 10]])
  expect(fare === null, `fare ${fare}`)
})

await testCase('LF5. no rate for the lane leaves the job unpriced', async () => {
  const truck = await F.createTruck(agency, 9000)
  const [line] = await order(acme, [[10, 20, pune, okhla]])
  const fare = await approvedFare(truck, [[line, 10]])
  expect(fare === null, `fare ${fare}`)
})

await testCase('LF6. a load mixing two clients stays unpriced', async () => {
  const other = await agreement('Other Steel')
  const truck = await F.createTruck(agency, 9000)
  const [a] = await order(acme, [[10, 20, okhla, pune]])
  const [b] = await order(other, [[10, 20, okhla, pune]])
  const fare = await approvedFare(truck, [[a, 10], [b, 10]])
  expect(fare === null, `fare ${fare}`)
})

await testCase('LF7. a load with two drop sites stays unpriced', async () => {
  const truck = await F.createTruck(agency, 9000)
  const lines = await order(acme, [[10, 20, okhla, pune], [10, 20, okhla, nashik]])
  const fare = await approvedFare(truck, [[lines[0], 10], [lines[1], 10]])
  expect(fare === null, `fare ${fare}`)
})

await testCase('LF8. an expired rate is not used; the any-vehicle rate in force applies', async () => {
  const fresh = await agreement('Expiry Client')
  const a = await site(fresh, 'Gate A', 'Agra', '282001')
  const b = await site(fresh, 'Gate B', 'Bhopal', '462001')
  await tariff(fresh, { origin: 'Agra', destination: 'Bhopal', vehicle: 'eicher_14ft', amount: 50000, to: '2026-02-01' })
  await tariff(fresh, { origin: 'Agra', destination: 'Bhopal', amount: 21000 })
  const truck = await F.createTruck(agency, 9000)
  const [line] = await order(fresh, [[10, 20, a, b]])
  const fare = await approvedFare(truck, [[line, 10]])
  expect(fare === 21000, `fare ${fare}`)
})

await testCase('LF9. the freight helper is internal: staff cannot call it', async () => {
  const p = (await su(`SELECT
      has_function_privilege('authenticated', 'public.agency_load_plan_load_freight(uuid, date)', 'EXECUTE') AS auth,
      has_function_privilege('anon', 'public.agency_load_plan_load_freight(uuid, date)', 'EXECUTE') AS anon`)).rows[0]
  expect(p.auth === false && p.anon === false, `grants ${short(p)}`)
})

finish()
