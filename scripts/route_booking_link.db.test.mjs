#!/usr/bin/env node
/**
 * BOOK-28 (gap audit, P2): a planned route carries its rate-card cost basis and can be booked — PGlite battery.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). Replays the full supabase/migrations chain and
 * writes as the signed-in owner (`SET ROLE authenticated` with `request.jwt.claims`), the way PostgREST does.
 *
 * Contract under test (20261212091000_route_booking_link.sql):
 *   - routes.vehicle_type (catalog truck code, FK to trucks.code) and routes.cost_rate_per_km (the rate-card rupees
 *     per km the saved cost used, >= 0). Both nullable, so routes saved before stay valid.
 *   - shipments.route_id: nullable FK to routes ON DELETE SET NULL. A shipment may only link to a route its own
 *     created_by saved (route_not_owned otherwise), on insert and on update.
 *   - shipments.via_stops: text[] NOT NULL DEFAULT '{}', the route's stops between pickup and drop in order, kept on
 *     the shipment so the assigned driver (who cannot read the customer's routes) sees them. No NULL entries.
 *
 * Evidence class: local DB only (PGlite, single session). No hosted database.
 *
 * Usage:  node scripts/route_booking_link.db.test.mjs   (from the repo root)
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

async function createUser(tag) {
  const id = uid()
  const email = `${tag}-${seq}@example.com`
  await su(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, '{}'::jsonb)`, [id, email])
  await su(`INSERT INTO public.users (id, email) VALUES ($1, $2)`, [id, email])
  return id
}


async function saveRoute(ownerId, extra = {}) {
  const cols = ['name', 'start_location', 'destinations', 'total_distance', 'total_time', 'total_cost', 'status', 'created_by']
  const vals = ['Delhi run', 'Delhi', '{Jaipur,Agra}', 512, 12.8, 11264, 'planned', ownerId]
  for (const [k, v] of Object.entries(extra)) {
    cols.push(k)
    vals.push(v)
  }
  const ph = vals.map((_, i) => `$${i + 1}`).join(', ')
  return (await asUser(ownerId, `INSERT INTO public.routes (${cols.join(', ')}) VALUES (${ph}) RETURNING *`, vals)).rows[0]
}

async function bookShipment(ownerId, routeId) {
  return (await asUser(
    ownerId,
    `INSERT INTO public.shipments
       (shipment_id, customer_id, created_by, origin, destination, status, total_weight, estimated_cost, vehicle_type,
        pickup_date, route_id)
     VALUES ($1, NULL, $2, 'Delhi', 'Agra', 'pending', 900, NULL, 'eicher_14ft', '2026-12-20', $3)
     RETURNING id, route_id`,
    [`B28-${++seq}`, ownerId, routeId]
  )).rows[0]
}

async function createDriver(tag) {
  const userId = await createUser(tag)
  const id = uid()
  await su(
    `INSERT INTO public.drivers (id, user_id, full_name, phone, vehicle_type, status, is_online, pan_number)
     VALUES ($1, $2, $3, $4, 'eicher_14ft', 'approved', true, 'ABCDE1234F')`,
    [id, userId, `${tag} Driver`, `9${String(seq).padStart(9, '0')}`]
  )
  return { id, userId }
}

async function bookWithStops(ownerId, routeId, viaStops) {
  return (await asUser(
    ownerId,
    `INSERT INTO public.shipments
       (shipment_id, customer_id, created_by, origin, destination, status, total_weight, estimated_cost, vehicle_type,
        pickup_date, route_id, via_stops)
     VALUES ($1, NULL, $2, 'Delhi', 'Agra', 'pending', 900, NULL, 'eicher_14ft', '2026-12-20', $3, $4)
     RETURNING id, route_id, via_stops`,
    [`B28-${++seq}`, ownerId, routeId, viaStops]
  )).rows[0]
}

async function main() {
  await db.exec(BOOTSTRAP)
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
  for (const file of files) {
    try {
      await db.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'))
    } catch (error) {
      console.error(`FAIL: migration ${file}: ${firstLine(error)}`)
      process.exit(1)
    }
  }
  record('0. migration chain replays', true, `${files.length} files, last=${files[files.length - 1]}`)

  const ownerA = await createUser('route-a')
  const ownerB = await createUser('route-b')
  let routeA

  await testCase('R1. a route saves the truck type and the rate-card rate its cost was worked out from', async () => {
    routeA = await saveRoute(ownerA, { vehicle_type: 'eicher_14ft', cost_rate_per_km: 22 })
    expect(routeA.vehicle_type === 'eicher_14ft' && Number(routeA.cost_rate_per_km) === 22, JSON.stringify(routeA))
  })

  await testCase('R2. a route saved the old way (no truck type, no rate) still saves', async () => {
    const legacy = await saveRoute(ownerA, { toll_cost: 768, fuel_cost: 6144 })
    expect(legacy.vehicle_type === null && legacy.cost_rate_per_km === null, JSON.stringify(legacy))
  })

  await testCase('R3. a route truck type must be a catalog truck, and the rate cannot be negative', async () => {
    await expectRaises(saveRoute(ownerA, { vehicle_type: 'no_such_truck' }), 'foreign key')
    await expectRaises(saveRoute(ownerA, { vehicle_type: 'tata_ace', cost_rate_per_km: -1 }), 'check constraint')
  })

  await testCase('R4. the owner books a shipment from their own route; the link is kept', async () => {
    const s = await bookShipment(ownerA, routeA.id)
    expect(s.route_id === routeA.id, JSON.stringify(s))
  })

  await testCase("R5. a shipment cannot link to another user's route", async () => {
    await expectRaises(bookShipment(ownerB, routeA.id), 'route_not_owned')
    const own = await bookShipment(ownerB, null)
    await expectRaises(
      asUser(ownerB, `UPDATE public.shipments SET route_id = $1 WHERE id = $2`, [routeA.id, own.id]),
      'route_not_owned'
    )
  })

  await testCase('R6. deleting the route keeps the shipment and clears the link', async () => {
    const r = await saveRoute(ownerA, { vehicle_type: 'tata_407', cost_rate_per_km: 18 })
    const s = await bookShipment(ownerA, r.id)
    await asUser(ownerA, `DELETE FROM public.routes WHERE id = $1`, [r.id])
    const row = (await su(`SELECT id, route_id FROM public.shipments WHERE id = $1`, [s.id])).rows
    expect(row.length === 1 && row[0].route_id === null, JSON.stringify(row))
  })

  await testCase('R7. existing shipments are untouched (route_id NULL)', async () => {
    const n = (await su(`SELECT count(*)::int AS n FROM public.shipments WHERE route_id IS NOT NULL`)).rows[0].n
    expect(n === 1, `linked shipments: ${n}`)
    const nulls = (await su(`SELECT count(*)::int AS n FROM public.shipments WHERE via_stops IS NULL`)).rows[0].n
    expect(nulls === 0, `shipments with NULL via_stops: ${nulls}`)
  })

  await testCase('R8. a shipment booked from a route keeps the stops on the way, in route order', async () => {
    const s = await bookWithStops(ownerA, routeA.id, ['Jaipur', 'Dausa'])
    expect(JSON.stringify(s.via_stops) === JSON.stringify(['Jaipur', 'Dausa']), JSON.stringify(s))
  })

  await testCase('R9. a shipment booked without stops has an empty stop list, never NULL', async () => {
    const s = (await asUser(
      ownerA,
      `INSERT INTO public.shipments
         (shipment_id, customer_id, created_by, origin, destination, status, total_weight, vehicle_type, pickup_date)
       VALUES ($1, NULL, $2, 'Delhi', 'Agra', 'pending', 900, 'eicher_14ft', '2026-12-20')
       RETURNING via_stops`,
      [`B28-${++seq}`, ownerA]
    )).rows[0]
    expect(Array.isArray(s.via_stops) && s.via_stops.length === 0, JSON.stringify(s))
    await expectRaises(bookWithStops(ownerA, null, null), 'null value')
  })

  await testCase('R10. a stop list cannot hold a NULL entry', async () => {
    await expectRaises(bookWithStops(ownerA, routeA.id, ['Jaipur', null]), 'check constraint')
  })

  await testCase("R11. the assigned driver reads the stops on the shipment, though not the customer's route", async () => {
    const driver = await createDriver('route-driver')
    const s = await bookWithStops(ownerA, routeA.id, ['Jaipur'])
    await su(
      `INSERT INTO public.job_offers (shipment_id, driver_id, expires_at, status)
       VALUES ($1, $2, NOW() + interval '1 hour', 'accepted')`,
      [s.id, driver.id]
    )
    const rows = (await asUser(
      driver.userId,
      `SELECT s.origin, s.via_stops, s.destination
         FROM public.job_offers jo JOIN public.shipments s ON s.id = jo.shipment_id
        WHERE jo.driver_id = $1`,
      [driver.id]
    )).rows
    expect(rows.length === 1 && JSON.stringify(rows[0].via_stops) === JSON.stringify(['Jaipur']), JSON.stringify(rows))
    const route = (await asUser(driver.userId, `SELECT id FROM public.routes WHERE id = $1`, [routeA.id])).rows
    expect(route.length === 0, `driver read the route: ${JSON.stringify(route)}`)
  })

  const passed = results.filter((r) => r.pass).length
  const failed = results.filter((r) => !r.pass)
  console.log(`\n${passed}/${results.length} cases passed`)
  for (const f of failed) console.log(`  FAIL ${f.name} — ${f.detail}`)
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('FAIL:', firstLine(error))
  process.exit(1)
})
