#!/usr/bin/env node
/**
 * OPS-5: dispatcher staff could not create a job from an authorised shipment, because the client looked the
 * agency up by owner (transport_agencies.user_id = caller). agency_job_create resolves the caller's agency
 * from ownership OR an active dispatcher membership, re-checks the consent and shipment state, and is
 * idempotent on (agency_id, shipment_id). PGlite battery on the whole migration chain.
 *
 * Usage:  node scripts/agency_job_create.db.test.mjs   (from the repo root)
 */
import { openFixture } from './_opsP1Fixture.mjs'

const f = await openFixture()
const { expect, short, su, callAs, testCase } = f

const CREATE = `SELECT public.agency_job_create($1::uuid, $2::numeric) AS r`
const jobsFor = async (shipmentId) =>
  (await su(`SELECT agency_id, fare::float8 AS fare, status FROM public.agency_jobs WHERE shipment_id = $1`, [shipmentId])).rows

const owner = await f.createUser('jc-owner')
const agency = await f.createAgency(owner, 'Job Create A')
const otherOwner = await f.createUser('jc-owner-b')
await f.createAgency(otherOwner, 'Job Create B')
const dispatcher = await f.addStaff(agency, 'jc-dispatcher', 'dispatcher')
const viewer = await f.addStaff(agency, 'jc-viewer', 'viewer')
const finance = await f.addStaff(agency, 'jc-finance', 'finance')
const fleet = await f.addStaff(agency, 'jc-fleet', 'fleet_manager')
const customer = await f.createCustomer('JcCust')

await testCase('J1. agency_job_create is SECURITY DEFINER, search_path pinned, authenticated only', async () => {
  const p = (await su(
    `SELECT p.prosecdef, array_to_string(p.proconfig, ',') AS cfg,
            has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_x,
            has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_x
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = 'agency_job_create'`)).rows
  expect(p.length === 1, `functions found ${p.length}`)
  expect(p[0].prosecdef && /search_path=public/.test(p[0].cfg) && p[0].auth_x && !p[0].anon_x, short(p[0]))
})

await testCase('J2. the owner creates a pending job with the fare from an authorised shipment', async () => {
  const s = await f.createShipment(customer, { agencyId: agency })
  const r = await callAs(owner, CREATE, [s, 21000])
  expect(r.ok === true && r.state === 'created', `reply ${short(r)}`)
  expect(r.job && r.job.shipment_id === s && Number(r.job.fare) === 21000 && r.job.status === 'pending', `job ${short(r.job)}`)
  const rows = await jobsFor(s)
  expect(rows.length === 1 && rows[0].agency_id === agency && rows[0].fare === 21000, short(rows))
})

await testCase('J3. an active dispatcher of the agency creates the job (the OPS-5 bug)', async () => {
  const s = await f.createShipment(customer, { agencyId: agency })
  const r = await callAs(dispatcher, CREATE, [s, 15500])
  expect(r.ok === true && r.state === 'created', `reply ${short(r)}`)
  const rows = await jobsFor(s)
  expect(rows.length === 1 && rows[0].agency_id === agency && rows[0].status === 'pending', short(rows))
})

await testCase('J4. a repeat for the same shipment is already_exists and writes nothing new', async () => {
  const s = await f.createShipment(customer, { agencyId: agency })
  const first = await callAs(dispatcher, CREATE, [s, 15500])
  expect(first.ok === true && first.state === 'created', short(first))
  const again = await callAs(owner, CREATE, [s, 99999])
  expect(again.ok === true && again.state === 'already_exists', `reply ${short(again)}`)
  const rows = await jobsFor(s)
  expect(rows.length === 1 && rows[0].fare === 15500, `rows ${short(rows)}`)
})

await testCase('J5. viewer, finance and fleet-manager staff are refused and no job is written', async () => {
  const s = await f.createShipment(customer, { agencyId: agency })
  for (const [label, who] of [['viewer', viewer], ['finance', finance], ['fleet manager', fleet]]) {
    const r = await callAs(who, CREATE, [s, 1000])
    expect(r.raised === 'Your access scope does not allow this action.', `${label}: ${short(r)}`)
  }
  expect((await jobsFor(s)).length === 0, 'a job was written')
})

await testCase('J6. no consent, another agency, or a revoked consent is not_authorized and writes nothing', async () => {
  const noConsent = await f.createShipment(customer)
  const r1 = await callAs(owner, CREATE, [noConsent, 1000])
  expect(r1.ok === false && r1.error === 'not_authorized', `no consent: ${short(r1)}`)

  const theirs = await f.createShipment(customer, { agencyId: agency })
  const r2 = await callAs(otherOwner, CREATE, [theirs, 1000])
  expect(r2.ok === false && r2.error === 'not_authorized', `other agency: ${short(r2)}`)

  const revoked = await f.createShipment(customer, { agencyId: agency })
  await su(`UPDATE public.shipment_agency_consents SET revoked_at = now() WHERE shipment_id = $1`, [revoked])
  const r3 = await callAs(dispatcher, CREATE, [revoked, 1000])
  expect(r3.ok === false && r3.error === 'not_authorized', `revoked: ${short(r3)}`)

  const unknown = await callAs(owner, CREATE, [f.uid(), 1000])
  expect(unknown.ok === false && unknown.error === 'not_authorized', `unknown: ${short(unknown)}`)
  for (const s of [noConsent, theirs, revoked]) expect((await jobsFor(s)).length === 0, `job written for ${s}`)
})

await testCase('J7. a shipment that is no longer pending is shipment_closed and writes nothing', async () => {
  const s = await f.createShipment(customer, { agencyId: agency, status: 'delivered' })
  const r = await callAs(dispatcher, CREATE, [s, 1000])
  expect(r.ok === false && r.error === 'shipment_closed', `reply ${short(r)}`)
  expect((await jobsFor(s)).length === 0, 'a job was written')
})

await testCase('J8. a missing, zero, negative or above Rs 1 crore fare is invalid_fare and writes nothing', async () => {
  const s = await f.createShipment(customer, { agencyId: agency })
  for (const bad of [null, 0, -10, 10000000.01]) {
    const r = await callAs(owner, CREATE, [s, bad])
    expect(r.ok === false && r.error === 'invalid_fare', `fare ${bad}: ${short(r)}`)
  }
  expect((await jobsFor(s)).length === 0, 'a job was written')
})

// Review fix: creating a job is a dispatch write, so it takes the subscription lock and the dispatch check
// like agency_load_plan_approve and agency_job_assign_driver. Expired is dispatch-locked (SB003).
await testCase('J9. with billing enforcement on, an expired agency is refused with SB003 and an active agency creates the job', async () => {
  const sub = async (agencyId, userId, status) => su(
    `INSERT INTO public.subscriptions
       (user_id, agency_id, plan_id, status, billing_cycle, current_period_start, current_period_end)
     VALUES ($1, $2, (SELECT id FROM public.subscription_plans WHERE name = 'Starter'), $3, 'monthly',
             now() - interval '40 days', now() - interval '10 days')`,
    [userId, agencyId, status])
  const expiredOwner = await f.createUser('jc-exp-owner')
  const expiredAgency = await f.createAgency(expiredOwner, 'Job Create Expired')
  await sub(expiredAgency, expiredOwner, 'expired')
  const activeOwner = await f.createUser('jc-act-owner')
  const activeAgency = await f.createAgency(activeOwner, 'Job Create Active')
  await sub(activeAgency, activeOwner, 'active')
  const sExpired = await f.createShipment(customer, { agencyId: expiredAgency })
  const sActive = await f.createShipment(customer, { agencyId: activeAgency })
  await su(`UPDATE public.platform_billing_settings SET enforcement_enabled = true`)
  try {
    const refused = await callAs(expiredOwner, CREATE, [sExpired, 12000])
    expect(refused.raised && /SB003/.test(refused.raised), `expired: ${short(refused)}`)
    expect((await jobsFor(sExpired)).length === 0, 'a job was written for the expired agency')
    const ok = await callAs(activeOwner, CREATE, [sActive, 12000])
    expect(ok.ok === true && ok.state === 'created', `active: ${short(ok)}`)
    expect((await jobsFor(sActive)).length === 1, 'no job for the active agency')
  } finally {
    await su(`UPDATE public.platform_billing_settings SET enforcement_enabled = false`)
  }
})

f.finish()
