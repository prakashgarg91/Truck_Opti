#!/usr/bin/env node
/**
 * PR #107 review follow-up: agency_vehicle_update must not set a truck's payload to 0, a negative number or NULL,
 * or above 60,000 kg, and agency_trucks.payload_kg carries a CHECK (positive, at most 60,000 kg, NULL allowed for
 * old rows) added NOT VALID. PGlite battery on the whole migration chain.
 *
 * Usage:  node scripts/vehicle_update_payload_bounds.db.test.mjs   (from the repo root)
 */
import { openFixture } from './_opsP1Fixture.mjs'

const f = await openFixture()
const { expect, short, su, callAs, testCase } = f

const UPDATE_SQL = `SELECT public.agency_vehicle_update($1::uuid, $2::int, $3::jsonb) AS r`
const truck = async (id) =>
  (await su(`SELECT payload_kg::float8 AS payload_kg, version, notes FROM public.agency_trucks WHERE id = $1`, [id])).rows[0]
const BOUNDS = 'Payload must be more than 0 kg and at most 60000 kg.'

const owner = await f.createUser('pb-owner')
const agency = await f.createAgency(owner, 'Payload Bounds')
const fleet = await f.addStaff(agency, 'pb-fleet', 'fleet_manager')

await testCase('PB1. agency_vehicle_update refuses a payload of 0, negative, NULL or above 60,000 kg; nothing changes', async () => {
  const t = await f.createTruck(agency, 4000)
  const before = await truck(t)
  for (const bad of [0, -1, null, 60000.5, 100000]) {
    const r = await callAs(owner, UPDATE_SQL, [t, before.version, JSON.stringify({ payload_kg: bad })])
    expect(r.raised === BOUNDS, `payload ${bad}: ${short(r)}`)
  }
  const after = await truck(t)
  expect(after.payload_kg === 4000 && after.version === before.version, `changed: ${short(after)}`)
})

await testCase('PB2. a payload inside the bounds is still saved, by the owner and by a fleet manager', async () => {
  const t = await f.createTruck(agency, 4000)
  let v = (await truck(t)).version
  const r1 = await callAs(owner, UPDATE_SQL, [t, v, JSON.stringify({ payload_kg: 60000 })])
  expect(r1.ok === true, `owner 60000: ${short(r1)}`)
  v = (await truck(t)).version
  const r2 = await callAs(fleet, UPDATE_SQL, [t, v, JSON.stringify({ payload_kg: 7250.5 })])
  expect(r2.ok === true && (await truck(t)).payload_kg === 7250.5, `fleet 7250.5: ${short(r2)}`)
})

await testCase('PB3. a patch without payload_kg still works on a truck whose payload is NULL (old rows)', async () => {
  const t = await f.createTruck(agency, null)
  const before = await truck(t)
  const r = await callAs(owner, UPDATE_SQL, [t, before.version, JSON.stringify({ notes: 'serviced' })])
  expect(r.ok === true, `reply ${short(r)}`)
  const after = await truck(t)
  expect(after.payload_kg === null && after.notes === 'serviced', `row ${short(after)}`)
})

await testCase('PB4. agency_trucks has a NOT VALID CHECK on payload_kg (positive, at most 60,000 kg, NULL allowed)', async () => {
  const c = (await su(
    `SELECT convalidated, pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conrelid = 'public.agency_trucks'::regclass AND conname = 'agency_trucks_payload_kg_bounds'`)).rows
  expect(c.length === 1, `constraint rows ${c.length}`)
  expect(c[0].convalidated === false, 'constraint should be NOT VALID (old rows are not checked)')
  for (const bad of [0, -5, 60001]) {
    let raised = null
    try {
      await su(`INSERT INTO public.agency_trucks (agency_id, vehicle_type, rc_number, payload_kg) VALUES ($1, 'eicher_14ft', $2, $3)`,
        [agency, `DL01CK${f.next()}`, bad])
    } catch (e) {
      raised = String(e.message)
    }
    expect(raised && /agency_trucks_payload_kg_bounds/.test(raised), `insert ${bad} was not refused: ${raised}`)
  }
  await su(`INSERT INTO public.agency_trucks (agency_id, vehicle_type, rc_number, payload_kg) VALUES ($1, 'eicher_14ft', $2, NULL)`,
    [agency, `DL01CK${f.next()}`])
})

await testCase('PB5. agency_vehicle_update keeps SECURITY DEFINER, a pinned search_path and authenticated-only EXECUTE', async () => {
  const p = (await su(
    `SELECT p.prosecdef, array_to_string(p.proconfig, ',') AS cfg,
            has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_x,
            has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_x
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = 'agency_vehicle_update'`)).rows
  expect(p.length === 1 && p[0].prosecdef && /search_path=public/.test(p[0].cfg) && p[0].auth_x && !p[0].anon_x, short(p))
})

f.finish()
