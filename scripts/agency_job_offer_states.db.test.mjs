/**
 * OPS-8: after a driver is assigned the dispatcher can see whether they accepted, change the driver and
 * cancel the job. PGlite battery on a real PostgreSQL engine with every migration applied.
 *
 *   agency_job_offer_states()  read: the latest driver offer of each job of the caller's agency (status,
 *                              driver, times). Every staff scope may read it; no trip code is returned.
 *   agency_job_assign_driver   Change driver must work while the first driver has not answered, even when
 *                              the job's truck is already held for that driver (the hold belongs to the
 *                              offer being withdrawn, and withdrawing it releases the hold).
 *   agency_job_set_status      Cancel job works for an accepted job and withdraws the driver's offer.
 */
import { openFixture } from './_opsP1Fixture.mjs'

const F = await openFixture()
const { expect, short, testCase, finish, su, callAs } = F

const owner = await F.createUser('os-owner')
const agency = await F.createAgency(owner, 'OfferState')
const dispatcher = await F.addStaff(agency, 'os-disp', 'dispatcher')
const viewer = await F.addStaff(agency, 'os-viewer', 'viewer')
const driverA = await F.createDriver('osA', agency)
const driverB = await F.createDriver('osB', agency)
const truck = await F.createTruck(agency, 9000)
const customer = await F.createCustomer('os')

const otherOwner = await F.createUser('os-other')
const otherAgency = await F.createAgency(otherOwner, 'OtherState')
const otherDriver = await F.createDriver('osX', otherAgency)

const STATES = `SELECT public.agency_job_offer_states() AS r`

async function acceptedJob(asUser, agencyId) {
  const shipment = await F.createShipment(customer, { agencyId })
  const created = await callAs(asUser, `SELECT public.agency_job_create($1, 15000) AS r`, [shipment])
  expect(created && created.ok === true, `create ${short(created)}`)
  const accepted = await callAs(asUser, `SELECT public.agency_job_set_status($1, 'accepted') AS r`, [created.job.id])
  expect(accepted && accepted.ok === true, `accept ${short(accepted)}`)
  return created.job.id
}

const assign = (who, job, driverId) => callAs(who, `SELECT public.agency_job_assign_driver($1, $2) AS r`, [job, driverId])
const offersOf = async (job) =>
  (await su(`SELECT id, driver_id, status FROM public.job_offers WHERE agency_job_id = $1 ORDER BY offered_at, id`, [job])).rows
const stateOf = (reply, job) => (reply && Array.isArray(reply.offers) ? reply.offers.find((o) => o.job_id === job) : undefined)

let job1
let otherJob

await testCase('OS1. the dispatcher sees the waiting offer of an assigned job, with no trip codes', async () => {
  job1 = await acceptedJob(dispatcher, agency)
  const r = await assign(dispatcher, job1, driverA.driverId)
  expect(r && r.ok === true, `assign ${short(r)}`)
  const states = await callAs(dispatcher, STATES)
  expect(states && states.ok === true, `states ${short(states)}`)
  const s = stateOf(states, job1)
  expect(s && s.status === 'pending' && s.driver_id === driverA.driverId, `state ${short(s)}`)
  expect(typeof s.expires_at === 'string' && typeof s.offered_at === 'string', `times ${short(s)}`)
  const text = JSON.stringify(states)
  expect(!/otp/i.test(text), 'trip codes leaked')
})

await testCase('OS2. a viewer may read offer states too', async () => {
  const states = await callAs(viewer, STATES)
  expect(states && states.ok === true && stateOf(states, job1)?.status === 'pending', `viewer ${short(states)}`)
})

await testCase("OS3. another agency's offers are never returned, and theirs never ours", async () => {
  otherJob = await acceptedJob(otherOwner, otherAgency)
  const r = await assign(otherOwner, otherJob, otherDriver.driverId)
  expect(r && r.ok === true, `other assign ${short(r)}`)
  const mine = await callAs(dispatcher, STATES)
  expect(stateOf(mine, otherJob) === undefined, 'other agency offer visible')
  const theirs = await callAs(otherOwner, STATES)
  expect(stateOf(theirs, job1) === undefined && stateOf(theirs, otherJob)?.status === 'pending', `theirs ${short(theirs)}`)
})

await testCase('OS4. a customer, a driver and an anonymous caller are refused', async () => {
  const c = await callAs(customer.userId, STATES)
  expect(c && typeof c.raised === 'string', `customer ${short(c)}`)
  const d = await callAs(driverA.userId, STATES)
  expect(d && typeof d.raised === 'string', `driver ${short(d)}`)
  const p = (await su(`SELECT has_function_privilege('anon', 'public.agency_job_offer_states()', 'EXECUTE') AS anon,
                              has_function_privilege('authenticated', 'public.agency_job_offer_states()', 'EXECUTE') AS auth`)).rows[0]
  expect(p.anon === false && p.auth === true, `grants ${short(p)}`)
})

await testCase('OS5. Change driver works while the first driver has not answered, even with the truck held', async () => {
  const hold = await callAs(dispatcher, `SELECT public.agency_job_hold_truck($1, $2) AS r`, [job1, truck])
  expect(hold && hold.ok === true, `hold ${short(hold)}`)
  const r = await assign(dispatcher, job1, driverB.driverId)
  expect(r && r.ok === true && r.state === 'assigned', `change ${short(r)}`)
  const offers = await offersOf(job1)
  expect(offers.length === 2 && offers[0].status === 'cancelled' && offers[1].status === 'pending'
    && offers[1].driver_id === driverB.driverId, `offers ${short(offers)}`)
  const held = (await su(`SELECT status FROM public.fleet_assignment_reservations WHERE agency_job_id = $1 AND driver_id = $2`,
    [job1, driverA.driverId])).rows
  expect(held.length === 1 && held[0].status === 'released', `old hold ${short(held)}`)
  const s = stateOf(await callAs(dispatcher, STATES), job1)
  expect(s && s.status === 'pending' && s.driver_id === driverB.driverId, `latest ${short(s)}`)
})

await testCase('OS6. a hold for a driver who accepted still blocks the change (trip_started)', async () => {
  await su(`UPDATE public.job_offers SET status = 'accepted', responded_at = now() WHERE agency_job_id = $1 AND status = 'pending'`, [job1])
  const s = stateOf(await callAs(dispatcher, STATES), job1)
  expect(s && s.status === 'accepted', `state ${short(s)}`)
  const r = await assign(dispatcher, job1, driverA.driverId)
  expect(r && r.ok === false && r.error === 'trip_started', `change ${short(r)}`)
})

await testCase('OS7. Cancel job works for an accepted job and withdraws the offer', async () => {
  const r = await callAs(dispatcher, `SELECT public.agency_job_set_status($1, 'cancelled') AS r`, [job1])
  expect(r && r.ok === true, `cancel ${short(r)}`)
  const job = (await su(`SELECT status FROM public.agency_jobs WHERE id = $1`, [job1])).rows[0]
  expect(job.status === 'cancelled', `job ${short(job)}`)
  const s = stateOf(await callAs(dispatcher, STATES), job1)
  expect(s && s.status === 'cancelled', `offer ${short(s)}`)
})

await testCase('OS8. a viewer cannot change the driver', async () => {
  const job = await acceptedJob(dispatcher, agency)
  const r = await assign(viewer, job, driverA.driverId)
  expect(r && (typeof r.raised === 'string' || r.ok === false), `viewer assign ${short(r)}`)
})

finish()
