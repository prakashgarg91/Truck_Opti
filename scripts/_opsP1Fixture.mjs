// Shared fixture for the agency-ops P1 batteries (OPS-5, OPS-7, OPS-8, OPS-10, payload bounds):
// PGlite with every migration, seed helpers, PostgREST-style caller switching and a tiny case runner.
import { bootstrapDb } from './_reviewFollowupsBoot.mjs'

export async function openFixture() {
  const { db } = await bootstrapDb()
  const results = []
  let seq = 0
  const uid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`
  const next = () => ++seq

  const firstLine = (error) => String(error && error.message ? error.message : error).split('\n')[0].trim()
  const parseJson = (value) => (typeof value === 'string' ? JSON.parse(value) : value)
  const short = (value) => String(JSON.stringify(value)).slice(0, 240)

  function expect(cond, message) {
    if (!cond) throw new Error(message)
  }

  async function testCase(name, fn) {
    try {
      await fn()
      results.push({ name, pass: true })
      console.log(`PASS  ${name}`)
    } catch (error) {
      results.push({ name, pass: false })
      console.log(`FAIL  ${name} — ${firstLine(error).slice(0, 300)}`)
    }
  }

  function finish() {
    const failed = results.filter((r) => !r.pass)
    console.log(`\n${results.length - failed.length}/${results.length} cases passed`)
    process.exit(failed.length === 0 ? 0 : 1)
  }

  async function actAsService() {
    await db.exec('RESET ROLE')
    await db.query(`SELECT set_config('request.jwt.claims', '{}', false)`)
  }

  async function su(sql, params = []) {
    await actAsService()
    return db.query(sql, params)
  }

  /** Runs one statement as `sub` (authenticated). Resolves to the `r` column as jsonb, or {raised}. */
  async function callAs(sub, sql, params = []) {
    await db.exec('RESET ROLE')
    await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ sub, role: 'authenticated' })])
    await db.exec('SET ROLE authenticated')
    try {
      const result = await db.query(sql, params)
      return result.rows[0] && 'r' in result.rows[0] ? parseJson(result.rows[0].r) : { rows: result.rows }
    } catch (error) {
      return { raised: firstLine(error) }
    } finally {
      await actAsService()
    }
  }

  async function createUser(tag) {
    const id = uid()
    const email = `${tag}-${seq}@example.com`
    await su(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, '{}'::jsonb)`, [id, email])
    await su(`INSERT INTO public.users (id, email) VALUES ($1, $2)`, [id, email])
    return id
  }

  async function createAgency(userId, tag) {
    const id = uid()
    await su(
      `INSERT INTO public.transport_agencies (id, user_id, company_name, city, status, gstin, pan_number)
       VALUES ($1, $2, $3, 'Delhi', 'approved', $4, $5)`,
      [id, userId, `${tag} Transport Pvt Ltd`, `07ABCDE${1000 + seq}A1Z5`, `ABCDE${4000 + seq}Q`]
    )
    return id
  }

  async function addStaff(agencyId, tag, scope) {
    const userId = await createUser(tag)
    await su(
      `INSERT INTO public.agency_memberships (id, agency_id, user_id, scope, status) VALUES ($1, $2, $3, $4, 'active')`,
      [uid(), agencyId, userId, scope]
    )
    return userId
  }

  /** Approved driver row for a user; optionally employed by an agency. Returns { driverId, userId }. */
  async function createDriver(tag, agencyId = null) {
    const userId = await createUser(`${tag}-drv`)
    const driverId = uid()
    await su(
      `INSERT INTO public.drivers (id, user_id, full_name, phone, vehicle_type, status, is_online, pan_number)
       VALUES ($1, $2, $3, $4, 'eicher_14ft', 'approved', true, 'ABCDE1234F')`,
      [driverId, userId, `${tag} Driver`, `9${String(seq).padStart(9, '0')}`]
    )
    if (agencyId) {
      await su(
        `INSERT INTO public.agency_driver_employment (id, agency_id, driver_id, licence_number, licence_class, licence_expiry, status)
         VALUES ($1, $2, $3, $4, 'HGV', '2030-01-01', 'active')`,
        [uid(), agencyId, driverId, `DL-${tag}-${seq}`]
      )
    }
    return { driverId, userId }
  }

  async function createCustomer(tag) {
    const userId = await createUser(`${tag}-cust`)
    const id = uid()
    await su(
      `INSERT INTO public.customers (id, name, phone, email, address, city, state, pincode, gst_number, pan_number, created_by)
       VALUES ($1, $2, $3, $4, $5, 'Delhi', 'Delhi', '110001', $6, $7, $8)`,
      [id, `${tag} Logistics Pvt Ltd`, '99999999' + String(seq % 100).padStart(2, '0'), `${tag.toLowerCase()}-${seq}@example.com`,
        `${tag} Street`, `ABCDE${1000 + seq}F`, `FGHIJ${2000 + seq}K`, userId]
    )
    return { customerId: id, userId }
  }

  /** A pending customer shipment; with `agencyId` and `via` it also carries an active consent for that agency. */
  async function createShipment(customer, { agencyId = null, via = 'customer_consent', status = 'pending', cost = 18500 } = {}) {
    const id = uid()
    await su(
      `INSERT INTO public.shipments
         (id, shipment_id, customer_id, created_by, origin, destination, status, total_weight, estimated_cost,
          vehicle_type, pickup_date, goods_description, estimated_value)
       VALUES ($1, $2, $3, $4, 'Delhi', 'Jaipur', $5, 1200, $6, 'eicher_14ft', '2026-12-12', 'Electronics', 75000)`,
      [id, `OPS-${next()}-${Date.now()}`, customer.customerId, customer.userId, status, cost]
    )
    if (agencyId) {
      await su(
        `INSERT INTO public.shipment_agency_consents (shipment_id, agency_id, granted_via, granted_by)
         VALUES ($1, $2, $3, $4)`,
        [id, agencyId, via, customer.userId]
      )
    }
    return id
  }

  async function createTruck(agencyId, payloadKg = 5000) {
    const id = uid()
    await su(
      `INSERT INTO public.agency_trucks (id, agency_id, vehicle_type, rc_number, payload_kg, is_available,
         insurance_expiry, fitness_expiry, permit_expiry, puc_expiry)
       VALUES ($1, $2, 'eicher_14ft', $3, $4, true, '2030-01-01', '2030-01-01', '2030-01-01', '2030-01-01')`,
      [id, agencyId, `DL01OP${String(next()).padStart(4, '0')}`, payloadKg]
    )
    return id
  }

  return {
    db, uid, next, expect, short, parseJson, testCase, finish, su, callAs,
    createUser, createAgency, addStaff, createDriver, createCustomer, createShipment, createTruck,
  }
}
