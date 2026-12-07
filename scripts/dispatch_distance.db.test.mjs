#!/usr/bin/env node
/**
 * BOOK-23 (gap audit, P2): booking dispatch reaches drivers near the pickup first — PGlite battery.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the full supabase/migrations chain
 * and calls dispatch_job_to_drivers / redispatch_shipment the way PostgREST does (`SET ROLE authenticated` with
 * `request.jwt.claims`).
 *
 * Contract under test (20261212090000_dispatch_by_distance.sql):
 *   - The pickup (shipments.origin) and each driver are placed with dispatch_city_point (the same city table as
 *     frontend/src/lib/routeOptimizer/distance.ts). A driver is placed by drivers.home_city only (the city they
 *     gave at registration). A position shared on a trip under the #53 consent is NOT used: that consent covers
 *     the one trip, not matching for new loads (owner question in the PR).
 *   - Reach widens by dispatch round, by straight-line km: round 1 (the booking) within 50 km, round 2 within
 *     150 km, round 3 the pickup's state, round 4 and later every driver of the truck type, including drivers
 *     with no known city. Each attempt row records the reach used, and redispatch_shipment returns it.
 *   - When nobody is in reach for this round, the call widens to the nearest band that has a driver, so a
 *     booking is never stranded. A pickup that is not a known city reaches every driver, as before.
 *   - Unchanged: the shipment's own vehicle_type, the 10-minute wait, is_redispatch logging, drivers who
 *     declined are not asked again, the 5-round cap.
 *
 * Evidence class: local DB only (PGlite, single session). No hosted database.
 *
 * Usage:  node scripts/dispatch_distance.db.test.mjs   (from the repo root)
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

async function seedDriver(tag, vehicleType, homeCity = null) {
  const userId = await createUser(tag)
  const driverId = uid()
  const phone = `9${String(seq).padStart(9, '0')}`
  await su(
    `INSERT INTO public.drivers (id, user_id, full_name, phone, vehicle_type, rc_number, status, is_online, pan_number, home_city)
     VALUES ($1, $2, $3, $4, $5, $6, 'approved', true, 'ABCDE1234F', $7)`,
    [driverId, userId, `${tag} Driver`, phone, vehicleType, `MH01LC${1000 + seq}`, homeCity]
  )
  return { userId, driverId, tag }
}

async function seedShipment(customerUserId, tag, vehicleType, origin) {
  const id = uid()
  await su(
    `INSERT INTO public.shipments
       (id, shipment_id, customer_id, created_by, origin, destination, status, total_weight, estimated_cost,
        vehicle_type, pickup_date, goods_description, estimated_value)
     VALUES ($1, $2, NULL, $3, $4, 'Kolkata', 'pending', 1200, NULL, $5, '2026-12-20', 'Cartons', 50000)`,
    [id, `B23-${tag}-${seq}`, customerUserId, origin, vehicleType]
  )
  return id
}

/** A position the driver shared on an earlier trip (#53 consent), `ageHours` old. */
async function sharedPosition(driver, customerUserId, lat, lng, ageHours, withConsentJob = true) {
  let jobId = null
  if (withConsentJob) {
    const s = await seedShipment(customerUserId, `pos-${driver.tag}`, 'none', 'Kolkata')
    jobId = uid()
    await su(
      `INSERT INTO public.job_offers (id, shipment_id, driver_id, offered_at, expires_at, status)
       VALUES ($1, $2, $3, now() - interval '3 days', now() - interval '2 days', 'expired')`,
      [jobId, s, driver.driverId]
    )
  }
  await su(
    `INSERT INTO public.driver_locations (driver_id, lat, lng, updated_at, consent_job_id)
     VALUES ($1, $2, $3, now() - make_interval(hours => $4), $5)
     ON CONFLICT (driver_id) DO UPDATE SET lat = EXCLUDED.lat, lng = EXCLUDED.lng, updated_at = EXCLUDED.updated_at,
       consent_job_id = EXCLUDED.consent_job_id`,
    [driver.driverId, lat, lng, ageHours, jobId]
  )
}

const dispatch = async (userId, shipmentId) =>
  (await asUser(userId, `SELECT public.dispatch_job_to_drivers($1::uuid, 'ignored') AS n`, [shipmentId])).rows[0].n
const redispatch = async (userId, shipmentId) =>
  (await asUser(userId, `SELECT public.redispatch_shipment($1::uuid) AS r`, [shipmentId])).rows[0].r
const offered = async (shipmentId) =>
  (await su(`SELECT DISTINCT driver_id FROM public.job_offers WHERE shipment_id = $1`, [shipmentId])).rows.map((r) => r.driver_id)
const ageAll = async (shipmentId) => {
  await su(
    `UPDATE public.job_offers SET offered_at = now() - interval '2 hours', expires_at = now() - interval '1 hour'
     WHERE shipment_id = $1`,
    [shipmentId]
  )
  await su(`UPDATE public.shipment_dispatch_attempts SET created_at = now() - interval '2 hours' WHERE shipment_id = $1`, [shipmentId])
}
const has = (list, driver) => list.includes(driver.driverId)
const names = (list, drivers) => drivers.filter((d) => has(list, d)).map((d) => d.tag).join(',') || '(none)'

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

  const customer = await createUser('customer')

  // Mumbai pickup. Thane ~20 km, Pune ~120 km, Nagpur ~690 km (same state), Delhi ~1150 km, and no location.
  const T = 'b23_ladder'
  const thane = await seedDriver('Thane', T, 'Thane')
  const pune = await seedDriver('Pune', T, 'Pune, Maharashtra')
  const nagpur = await seedDriver('Nagpur', T, 'Nagpur')
  const delhi = await seedDriver('Delhi', T, 'New Delhi')
  const nowhere = await seedDriver('Nowhere', T, null)
  const ladder = [thane, pune, nagpur, delhi, nowhere]

  const s = await seedShipment(customer, 'ladder', T, 'Mumbai')

  await testCase('D1. round 1 (booking) reaches the near driver only; far and unplaced drivers are not notified', async () => {
    const n = await dispatch(customer, s)
    const got = await offered(s)
    expect(n === 1 && has(got, thane) && got.length === 1, `n=${n}, offered ${names(got, ladder)}`)
  })

  await testCase('D2. round 2 widens to 150 km', async () => {
    await ageAll(s)
    const r = await redispatch(customer, s)
    const got = await offered(s)
    expect(r.ok === true, JSON.stringify(r))
    expect(has(got, pune) && !has(got, nagpur) && !has(got, delhi) && !has(got, nowhere), `offered ${names(got, ladder)}`)
  })

  await testCase('D3. round 3 widens to the pickup state', async () => {
    await ageAll(s)
    await redispatch(customer, s)
    const got = await offered(s)
    expect(has(got, nagpur) && !has(got, delhi) && !has(got, nowhere), `offered ${names(got, ladder)}`)
  })

  await testCase('D4. round 4 reaches every driver of the truck type, including one with no location', async () => {
    await ageAll(s)
    await redispatch(customer, s)
    const got = await offered(s)
    expect(ladder.every((d) => has(got, d)), `offered ${names(got, ladder)}`)
  })

  await testCase('D5. is_redispatch is logged false for the booking and true for each later round', async () => {
    const rows = (await su(
      `SELECT is_redispatch FROM public.shipment_dispatch_attempts WHERE shipment_id = $1 ORDER BY created_at, id`, [s]
    )).rows.map((r) => r.is_redispatch)
    expect(rows.filter((x) => x === false).length === 1 && rows.filter((x) => x === true).length === 3, JSON.stringify(rows))
  })

  await testCase('D6. the 5-round cap and the 10-minute wait still hold', async () => {
    await expectRaises(dispatch(customer, s), 'Drivers were just contacted')
    await ageAll(s)
    expect((await redispatch(customer, s)).ok === true, 'round 5')
    await ageAll(s)
    expect((await redispatch(customer, s)).ok === true, 'round 6 (5th re-dispatch)')
    await ageAll(s)
    const r = await redispatch(customer, s)
    expect(r.ok === false && r.error === 'too_many_rounds', JSON.stringify(r))
  })

  await testCase('D7. a driver who declined is not asked again in a wider round', async () => {
    const V = 'b23_decline'
    const near = await seedDriver('NearDecl', V, 'Mumbai')
    const mid = await seedDriver('MidDecl', V, 'Pune')
    const sh = await seedShipment(customer, 'decl', V, 'Mumbai')
    await dispatch(customer, sh)
    const offerId = (await su(`SELECT id FROM public.job_offers WHERE shipment_id = $1 AND driver_id = $2`, [sh, near.driverId])).rows[0].id
    await asUser(near.userId, `SELECT * FROM public.respond_to_job_offer($1::uuid, false, 'busy')`, [offerId])
    await ageAll(sh)
    const r = await redispatch(customer, sh)
    expect(r.ok === true && r.notified === 1, JSON.stringify(r))
    const statuses = (await su(`SELECT status FROM public.job_offers WHERE shipment_id = $1 AND driver_id = $2`, [sh, near.driverId])).rows
    expect(statuses.length === 1 && statuses[0].status === 'declined', JSON.stringify(statuses))
    expect(has(await offered(sh), mid), 'Pune driver not reached in round 2')
  })

  await testCase('D8. when nobody is near, the booking widens to the nearest band that has a driver', async () => {
    const V = 'b23_far'
    const far = await seedDriver('FarOnly', V, 'Delhi')
    const farther = await seedDriver('Farther', V, 'Guwahati')
    const unplaced = await seedDriver('Unplaced', V, 'Some village')
    const sh = await seedShipment(customer, 'far', V, 'Mumbai')
    const n = await dispatch(customer, sh)
    const got = await offered(sh)
    // Nobody within 50 km, 150 km or Maharashtra: the next band is "every driver".
    expect(n === 3 && [far, farther, unplaced].every((d) => has(got, d)), `n=${n}`)
    const V2 = 'b23_mid'
    const mid = await seedDriver('MidOnly', V2, 'Pune')
    const away = await seedDriver('AwayOnly', V2, 'Delhi')
    const sh2 = await seedShipment(customer, 'mid', V2, 'Mumbai')
    const n2 = await dispatch(customer, sh2)
    const got2 = await offered(sh2)
    expect(n2 === 1 && has(got2, mid) && !has(got2, away), `n=${n2}`)
  })

  await testCase('D9. a position shared on an earlier trip does not place the driver; the home city does', async () => {
    const V = 'b23_gps'
    const sharedNearHomeFar = await seedDriver('SharedGps', V, 'Delhi')
    await sharedPosition(sharedNearHomeFar, customer, 19.1, 72.88, 2)
    const homeNear = await seedDriver('HomeNear', V, 'Thane')
    const sh = await seedShipment(customer, 'gps', V, 'Mumbai')
    const n = await dispatch(customer, sh)
    const got = await offered(sh)
    expect(n === 1 && has(got, homeNear) && !has(got, sharedNearHomeFar), `n=${n}, offered ${names(got, [sharedNearHomeFar, homeNear])}`)
  })

  await testCase('D10. a pickup that is not a known city reaches every driver of the type, as before', async () => {
    const V = 'b23_unknown'
    const a = await seedDriver('UnkA', V, 'Mumbai')
    const b = await seedDriver('UnkB', V, null)
    const sh = await seedShipment(customer, 'unknown', V, 'Godown 7, Bhiwandi')
    const n = await dispatch(customer, sh)
    expect(n === 2 && has(await offered(sh), a) && has(await offered(sh), b), `n=${n}`)
  })

  await testCase('D11. dispatch_city_point matches whole city words and refuses two cities', async () => {
    const one = (await su(`SELECT * FROM public.dispatch_city_point('Mumbai Warehouse A')`)).rows
    expect(one.length === 1 && one[0].state_code === 'MH', JSON.stringify(one))
    expect((await su(`SELECT * FROM public.dispatch_city_point('Mumbai to Pune')`)).rows.length === 0, 'two cities matched')
    expect((await su(`SELECT * FROM public.dispatch_city_point('Pumpkin')`)).rows.length === 0, 'Pumpkin matched Pune')
    expect((await su(`SELECT * FROM public.dispatch_city_point('BENGALURU')`)).rows.length === 1, 'Bengaluru alias')
    expect((await su(`SELECT * FROM public.dispatch_city_point(NULL)`)).rows.length === 0, 'null place')
  })

  await testCase('D12. the SQL city table covers every city of the frontend route table', async () => {
    const src = readFileSync(join(REPO_ROOT, 'frontend', 'src', 'lib', 'routeOptimizer', 'distance.ts'), 'utf8')
    const decl = src.indexOf('export const CITY_COORDINATES')
    const open = src.indexOf('{', src.indexOf('=', decl))
    const block = src.slice(open, src.indexOf('}', open))
    const cities = [...block.matchAll(/^\s+([a-z]+):\s*\[/gm)].map((m) => m[1])
    expect(cities.length >= 30, `parsed ${cities.length} cities`)
    const missing = []
    for (const c of cities) {
      if ((await su(`SELECT * FROM public.dispatch_city_point($1)`, [c])).rows.length !== 1) missing.push(c)
    }
    expect(missing.length === 0, `missing ${missing.join(',')}`)
  })

  await testCase('D14. each attempt records its reach, and redispatch_shipment returns it', async () => {
    const V = 'b23_reach'
    await seedDriver('ReachNear', V, 'Mumbai')
    await seedDriver('ReachMid', V, 'Pune')
    const sh = await seedShipment(customer, 'reach', V, 'Mumbai')
    await dispatch(customer, sh)
    await ageAll(sh)
    const r = await redispatch(customer, sh)
    expect(r.ok === true && r.reach === '150km', JSON.stringify(r))
    const reach = (await su(
      `SELECT reach FROM public.shipment_dispatch_attempts WHERE shipment_id = $1 ORDER BY created_at, id`, [sh]
    )).rows.map((x) => x.reach)
    expect(JSON.stringify(reach) === JSON.stringify(['50km', '150km']), JSON.stringify(reach))
    const unknown = await seedShipment(customer, 'reach-unknown', V, 'Somewhere else')
    await dispatch(customer, unknown)
    const u = (await su(`SELECT reach FROM public.shipment_dispatch_attempts WHERE shipment_id = $1`, [unknown])).rows
    expect(u.length === 1 && u[0].reach === 'all', JSON.stringify(u))
  })

  await testCase('D13. clients cannot call the placement helpers', async () => {
    await expectRaises(asUser(customer, `SELECT * FROM public.dispatch_city_point('Mumbai')`), 'permission denied')
    await expectRaises(
      asUser(customer, `SELECT * FROM public.dispatch_driver_bands(gen_random_uuid(), 'b23_ladder', 'Mumbai')`),
      'permission denied'
    )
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
