#!/usr/bin/env node
/**
 * P1-5 M2 — column-level lockdown of sensitive identity and payout columns: SQL-level proof on PGlite.
 *
 * Replays the full supabase/migrations chain (including 20261204040000_sensitive_columns_lockdown.sql), then
 * drives the tables and RPCs through real role switching (SET ROLE + request.jwt.claims, as PostgREST does).
 *
 * Locked for anon and authenticated (no SELECT):
 *   drivers:            bank_account, ifsc_code, upi_id, pan_number, license_number, aadhaar_last4
 *   transport_agencies: bank_account, ifsc_code, pan_number
 *   customers:          pan_number
 *
 * Covered:
 *   - authenticated owner cannot SELECT a locked column directly (permission denied), nor `select *`
 *   - non-locked columns stay readable, and RLS still limits rows to the caller's own
 *   - owner RPCs return only the caller's own values; another user gets only their own row or nothing
 *   - a customer's PAN is returned only to its creator; another user gets NULL
 *   - owner writes still work (UPDATE on locked columns, UPDATE ... RETURNING on non-locked columns,
 *     INSERT ... RETURNING on non-locked columns)
 *   - a filter on a locked column fails loudly (documented)
 *   - anon cannot read the tables or execute the owner RPCs
 *   - service_role reads locked columns; the admin reveal RPC still returns values for an admin
 *
 * Not covered: PostgREST / GoTrue HTTP round-trips and the Deno edge runtime. Local DB evidence only.
 * It never touches a live project.
 *
 * Usage:  node scripts/sensitive_columns_lockdown.db.test.mjs
 * Exit 0 = every case passed. A missing PGlite install is a loud failure.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BOOTSTRAP } from './_pgliteBootstrap.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(here, '..')
const PGLITE_BASE = join(REPO_ROOT, 'frontend', 'node_modules', '@electric-sql', 'pglite')
const MIGRATIONS_DIR = join(REPO_ROOT, 'supabase', 'migrations')
const LOCKDOWN_FILE = '20261204040000_sensitive_columns_lockdown.sql'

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

/** Runs fn and asserts it throws an error whose first message line contains expected. */
async function expectError(fn, expected) {
  try {
    await fn()
  } catch (error) {
    const message = error && error.message ? error.message.split('\n')[0] : String(error)
    expect(message.includes(expected), `expected error containing "${expected}", got: ${JSON.stringify(message)}`)
    return message
  }
  throw new Error(`expected an error containing "${expected}", but the call succeeded`)
}

async function applyMigrations() {
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
  for (const file of files) {
    try {
      await db.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'))
    } catch (error) {
      const message = error && error.message ? error.message.split('\n')[0] : String(error)
      throw new Error(`migration ${file} failed: ${message}`)
    }
  }
  return files
}

let seq = 0
const uid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`

async function createUser(tag, role = null) {
  const id = uid()
  const email = `${tag}-${seq}@example.com`
  await db.query(`INSERT INTO auth.users (id, email) VALUES ($1, $2)`, [id, email])
  if (role) {
    await db.query(`INSERT INTO public.users (id, email, role) VALUES ($1, $2, $3)`, [id, email, role])
  } else {
    await db.query(`INSERT INTO public.users (id, email) VALUES ($1, $2)`, [id, email])
  }
  return id
}

async function createDriver(userId, tag, pan, bank, upi) {
  const id = uid()
  await db.query(
    `INSERT INTO public.drivers (id, user_id, full_name, phone, vehicle_type, status, is_online, pan_number,
                                 bank_account, ifsc_code, upi_id, license_number, aadhaar_last4)
     VALUES ($1, $2, $3, $4, 'eicher_14ft', 'approved', true, $5, $6, 'HDFC0001234', $7, 'DL0120190001234', '4321')`,
    [id, userId, `${tag} Driver`, `9${String(seq).padStart(9, '0')}`, pan, bank, upi]
  )
  return id
}

async function createAgency(userId, tag, pan, bank) {
  const id = uid()
  await db.query(
    `INSERT INTO public.transport_agencies (id, user_id, company_name, city, status, gstin, pan_number,
                                            bank_account, ifsc_code)
     VALUES ($1, $2, $3, 'Delhi', 'approved', $4, $5, $6, 'ICIC0000777')`,
    [id, userId, `${tag} Transport Pvt Ltd`, `07ABCDE${1000 + seq}A1Z5`, pan, bank]
  )
  return id
}

async function createCustomer(createdBy, tag, pan) {
  const id = uid()
  await db.query(
    `INSERT INTO public.customers (id, name, phone, address, city, state, pincode, pan_number, created_by)
     VALUES ($1, $2, '+919800000000', '1 Main Road', 'Jaipur', 'Rajasthan', '302001', $3, $4)`,
    [id, `${tag} Customer`, pan, createdBy]
  )
  return id
}

// Role/claims switching, as PostgREST does per request.
async function actAs(sub) {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, [
    sub ? JSON.stringify({ sub, role: 'authenticated' }) : '{}',
  ])
  await db.exec('SET ROLE authenticated')
}

async function actAsAnon() {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, ['{}'])
  await db.exec('SET ROLE anon')
}

async function actAsService() {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, [
    JSON.stringify({ role: 'service_role' }),
  ])
  await db.exec('SET ROLE service_role')
}

async function actAsSuperuser() {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, ['{}'])
}

async function main() {
  await db.exec(BOOTSTRAP)
  const applied = await applyMigrations()
  record(
    'L0. migration chain replays cleanly (includes 20261204040000_sensitive_columns_lockdown.sql)',
    applied.includes(LOCKDOWN_FILE),
    `${applied.length} files`
  )

  // Fixtures (superuser, before the lockdown is exercised).
  await actAsSuperuser()
  const adminId = await createUser('admin', 'admin')
  const ownerId = await createUser('driver-owner')
  const otherId = await createUser('other-driver')
  const agencyUserId = await createUser('agency-owner')
  const otherAgencyUserId = await createUser('other-agency-owner')
  const freshId = await createUser('fresh-driver')
  const driverId = await createDriver(ownerId, 'Ravi', 'ABCDE1234F', '50100012345678', 'ravi@okhdfc')
  const otherDriverId = await createDriver(otherId, 'Mohan', 'PQRSO5678M', '60200098765432', 'mohan@okaxis')
  const agencyId = await createAgency(agencyUserId, 'Sharma', 'ABCDE4000Q', '777700001111')
  const otherAgencyId = await createAgency(otherAgencyUserId, 'Gupta', 'LMNOP2222K', '888800002222')
  const customerId = await createCustomer(agencyUserId, 'Kiran', 'FGHIJ7777Z')

  // ---- structural: privileges read back from the catalogue -------------------
  await actAsSuperuser()
  const colPriv = async (table, col, role) =>
    (
      await db.query(`SELECT has_column_privilege($1, format('public.%I', $2::text), $3, 'SELECT') AS ok`, [role, table, col])
    ).rows[0].ok
  const locked = [
    ['drivers', 'bank_account'], ['drivers', 'ifsc_code'], ['drivers', 'upi_id'],
    ['drivers', 'pan_number'], ['drivers', 'license_number'], ['drivers', 'aadhaar_last4'],
    ['transport_agencies', 'bank_account'], ['transport_agencies', 'ifsc_code'], ['transport_agencies', 'pan_number'],
    ['customers', 'pan_number'],
  ]
  const leaks = []
  for (const [t, c] of locked) {
    for (const role of ['anon', 'authenticated']) {
      if (await colPriv(t, c, role)) leaks.push(`${role} ${t}.${c}`)
    }
  }
  record('L1. catalogue: anon and authenticated hold no SELECT on any locked column', leaks.length === 0, leaks.join(', ') || `${locked.length * 2} pairs checked`)

  const keep = [['drivers', 'full_name'], ['drivers', 'status'], ['drivers', 'user_id'], ['transport_agencies', 'company_name'], ['customers', 'name']]
  const lostKeep = []
  for (const [t, c] of keep) {
    if (!(await colPriv(t, c, 'authenticated'))) lostKeep.push(`${t}.${c}`)
  }
  record('L2. catalogue: authenticated keeps SELECT on non-sensitive columns', lostKeep.length === 0, lostKeep.join(', ') || `${keep.length} checked`)

  // ---- direct reads by an owner ------------------------------------------------
  await actAs(ownerId)
  await expectError(() => db.query(`SELECT bank_account FROM public.drivers`), 'permission denied')
  await expectError(() => db.query(`SELECT pan_number FROM public.drivers WHERE user_id = $1`, [ownerId]), 'permission denied')
  await expectError(() => db.query(`SELECT upi_id FROM public.drivers`), 'permission denied')
  record('L3. owner cannot SELECT bank_account, pan_number or upi_id from drivers', true, 'permission denied (42501)')

  await expectError(() => db.query(`SELECT * FROM public.drivers`), 'permission denied')
  record(
    'L4. `select *` on drivers fails loudly (PostgREST select=* returns an error, not the locked columns)',
    true,
    'permission denied for table drivers. The app uses explicit column lists.'
  )

  const own = await db.query(`SELECT id, full_name, status, is_online FROM public.drivers WHERE user_id = $1`, [ownerId])
  record(
    'L5. owner reads non-sensitive columns of their own row',
    own.rows.length === 1 && own.rows[0].id === driverId && own.rows[0].full_name === 'Ravi Driver',
    `rows=${own.rows.length}`
  )

  const someoneElse = await db.query(`SELECT id, full_name FROM public.drivers WHERE id = $1`, [otherDriverId])
  record('L6. RLS still hides another driver row from the owner (0 rows, no error)', someoneElse.rows.length === 0, `rows=${someoneElse.rows.length}`)

  await expectError(() => db.query(`SELECT id FROM public.drivers WHERE bank_account = '50100012345678'`), 'permission denied')
  record('L7. a filter on a locked column fails loudly (documented; the app never filters on one)', true, 'permission denied')

  // ---- owner RPC: own values only -----------------------------------------------
  const ownProfile = await db.query(`SELECT * FROM public.driver_own_sensitive_profile()`)
  const op = ownProfile.rows[0] || {}
  record(
    'L8. driver_own_sensitive_profile() returns the caller\'s own locked values',
    ownProfile.rows.length === 1 &&
      op.driver_id === driverId &&
      op.pan_number === 'ABCDE1234F' &&
      op.bank_account === '50100012345678' &&
      op.ifsc_code === 'HDFC0001234' &&
      op.upi_id === 'ravi@okhdfc' &&
      op.license_number === 'DL0120190001234' &&
      op.aadhaar_last4 === '4321',
    `rows=${ownProfile.rows.length}`
  )

  await actAs(otherId)
  const otherProfile = await db.query(`SELECT * FROM public.driver_own_sensitive_profile()`)
  record(
    'L9. another driver gets only their own row from the owner RPC (never Ravi\'s)',
    otherProfile.rows.length === 1 && otherProfile.rows[0].driver_id === otherDriverId && otherProfile.rows[0].pan_number === 'PQRSO5678M',
    `rows=${otherProfile.rows.length}`
  )

  await actAs(adminId)
  const adminProfile = await db.query(`SELECT * FROM public.driver_own_sensitive_profile()`)
  record('L10. an admin with no driver row gets zero rows from the owner RPC (no admin override)', adminProfile.rows.length === 0, `rows=${adminProfile.rows.length}`)

  // ---- agency owner ---------------------------------------------------------------
  await actAs(agencyUserId)
  await expectError(() => db.query(`SELECT pan_number FROM public.transport_agencies`), 'permission denied')
  await expectError(() => db.query(`SELECT bank_account, ifsc_code FROM public.transport_agencies`), 'permission denied')
  record('L11. agency owner cannot SELECT pan_number, bank_account or ifsc_code from transport_agencies', true, 'permission denied')

  const agencyRow = await db.query(`SELECT id, company_name, status FROM public.transport_agencies WHERE user_id = $1`, [agencyUserId])
  record(
    'L12. agency owner reads non-sensitive columns of their own agency row',
    agencyRow.rows.length === 1 && agencyRow.rows[0].id === agencyId && agencyRow.rows[0].company_name === 'Sharma Transport Pvt Ltd',
    `rows=${agencyRow.rows.length}`
  )

  const ownIdentity = await db.query(`SELECT * FROM public.agency_own_sensitive_identity()`)
  record(
    'L13. agency_own_sensitive_identity() returns the owner\'s own PAN, bank and IFSC',
    ownIdentity.rows.length === 1 &&
      ownIdentity.rows[0].agency_id === agencyId &&
      ownIdentity.rows[0].pan_number === 'ABCDE4000Q' &&
      ownIdentity.rows[0].bank_account === '777700001111' &&
      ownIdentity.rows[0].ifsc_code === 'ICIC0000777',
    `rows=${ownIdentity.rows.length}`
  )

  await actAs(otherAgencyUserId)
  const otherIdentity = await db.query(`SELECT * FROM public.agency_own_sensitive_identity()`)
  record(
    'L14. a second agency owner gets only their own identity row (never Sharma\'s)',
    otherIdentity.rows.length === 1 && otherIdentity.rows[0].agency_id === otherAgencyId && otherIdentity.rows[0].pan_number === 'LMNOP2222K',
    `rows=${otherIdentity.rows.length}`
  )

  // ---- customers: PAN only for the creator ---------------------------------------
  await actAs(agencyUserId)
  await expectError(() => db.query(`SELECT name, pan_number FROM public.customers`), 'permission denied')
  const ownCustomer = await db.query(`SELECT id, name FROM public.customers WHERE id = $1`, [customerId])
  record('L15. customers: creator reads non-sensitive columns; pan_number needs the RPC', ownCustomer.rows.length === 1, `rows=${ownCustomer.rows.length}`)

  const creatorPan = await db.query(`SELECT public.customer_own_sensitive_pan($1) AS pan`, [customerId])
  record('L16. customer_own_sensitive_pan() returns the PAN to its creator', creatorPan.rows[0].pan === 'FGHIJ7777Z', `pan set=${creatorPan.rows[0].pan !== null}`)

  await actAs(otherAgencyUserId)
  const strangerPan = await db.query(`SELECT public.customer_own_sensitive_pan($1) AS pan`, [customerId])
  record('L17. customer_own_sensitive_pan() returns NULL to any other user (id guess reveals nothing)', strangerPan.rows[0].pan === null)

  // ---- owner writes still work ------------------------------------------------------
  await actAs(ownerId)
  const upd = await db.query(
    `UPDATE public.drivers SET upi_id = 'ravi.new@okhdfc', bank_account = '50100012345679' WHERE user_id = $1 RETURNING id, full_name`,
    [ownerId]
  )
  record('L18. owner UPDATE of locked columns still works (RETURNING non-sensitive columns)', upd.rows.length === 1 && upd.rows[0].id === driverId, `rows=${upd.rows.length}`)

  const updOnline = await db.query(`UPDATE public.drivers SET is_online = false WHERE user_id = $1 RETURNING id`, [ownerId])
  record('L19. owner UPDATE of a non-sensitive column still works (is_online, RETURNING id)', updOnline.rows.length === 1, `rows=${updOnline.rows.length}`)

  await actAs(agencyUserId)
  const agencyPanSave = await db.query(
    `UPDATE public.transport_agencies SET pan_number = 'ABCDE9999Z' WHERE id = $1 RETURNING updated_at`,
    [agencyId]
  )
  record(
    'L20. agency owner savePan pattern (UPDATE pan_number RETURNING updated_at) still works',
    agencyPanSave.rows.length === 1 && agencyPanSave.rows[0].updated_at !== null,
    `rows=${agencyPanSave.rows.length}`
  )
  await expectError(
    () => db.query(`UPDATE public.transport_agencies SET company_name = 'X' WHERE id = $1 RETURNING pan_number`, [agencyId]),
    'permission denied'
  )
  record('L21. an UPDATE that RETURNs a locked column fails loudly (the app never does this)', true, 'permission denied')

  await actAs(agencyUserId)
  const custUpd = await db.query(
    `UPDATE public.customers SET city = 'Udaipur', pan_number = 'FGHIJ8888Y' WHERE id = $1 RETURNING id, name, city`,
    [customerId]
  )
  record(
    'L22. customer UPDATE with the app\'s non-sensitive RETURNING list still works',
    custUpd.rows.length === 1 && custUpd.rows[0].city === 'Udaipur',
    `rows=${custUpd.rows.length}`
  )

  const custIns = await db.query(
    `INSERT INTO public.customers (name, phone, address, city, state, pincode, pan_number, created_by)
     VALUES ('New Customer', '+919800000001', '2 Main Road', 'Jaipur', 'Rajasthan', '302001', 'KLMNO3333P', $1)
     RETURNING id, name, city, created_by`,
    [agencyUserId]
  )
  record('L23. customer INSERT with a non-sensitive RETURNING list still works', custIns.rows.length === 1 && custIns.rows[0].created_by === agencyUserId, `rows=${custIns.rows.length}`)

  // Register flow shape: a new user inserts their own driver row with a locked column and RETURNING id only.
  await actAs(freshId)
  const driverInsertOwn = await db.query(
    `INSERT INTO public.drivers (user_id, full_name, phone, vehicle_type, pan_number, bank_account, ifsc_code)
     VALUES ($1, 'Fresh Driver', '9000000099', 'eicher_14ft', 'ZZZZZ0000Z', '1', 'HDFC0000001') RETURNING id`,
    [freshId]
  )
  record('L24a. driver INSERT with locked columns and RETURNING id still works (register flow shape)', driverInsertOwn.rows.length === 1, `rows=${driverInsertOwn.rows.length}`)

  const foreignInsert = await db
    .query(
      `INSERT INTO public.drivers (user_id, full_name, phone, vehicle_type, pan_number) VALUES ($1, 'Impostor', '9000000098', 'eicher_14ft', 'ZZZZZ0001Z')`,
      [ownerId]
    )
    .then(() => 'inserted', (error) => error.message.split('\n')[0])
  record(
    'L24b. an insert for another user\'s user_id is refused by RLS',
    foreignInsert.includes('row-level security'),
    foreignInsert
  )

  // ---- anon ---------------------------------------------------------------------------
  await actAsAnon()
  await expectError(() => db.query(`SELECT id FROM public.drivers`), 'permission denied')
  await expectError(() => db.query(`SELECT bank_account FROM public.drivers`), 'permission denied')
  await expectError(() => db.query(`SELECT id FROM public.transport_agencies`), 'permission denied')
  await expectError(() => db.query(`SELECT id FROM public.customers`), 'permission denied')
  record('L25. anon cannot read drivers, transport_agencies or customers at all', true, 'permission denied')

  await expectError(() => db.query(`SELECT * FROM public.driver_own_sensitive_profile()`), 'permission denied')
  await expectError(() => db.query(`SELECT * FROM public.agency_own_sensitive_identity()`), 'permission denied')
  await expectError(() => db.query(`SELECT public.customer_own_sensitive_pan($1)`, [customerId]), 'permission denied')
  record('L26. anon cannot execute the three owner RPCs', true, 'permission denied')

  // ---- service_role and the admin reveal path ------------------------------------------------
  await actAsService()
  const svc = await db.query(`SELECT bank_account, pan_number FROM public.drivers WHERE id = $1`, [driverId])
  record(
    'L27. service_role reads locked columns (edge functions keep working)',
    svc.rows.length === 1 && svc.rows[0].pan_number === 'ABCDE1234F' && svc.rows[0].bank_account === '50100012345679',
    `rows=${svc.rows.length}`
  )

  await actAs(adminId)
  const reveal = await db.query(`SELECT public.admin_reveal_sensitive_field('transport_agencies', $1, 'pan_number', 'lockdown test') AS v`, [agencyId])
  record('L28. admin reveal RPC still returns a locked value (SECURITY DEFINER path, audited)', reveal.rows[0].v === 'ABCDE9999Z', `value set=${reveal.rows[0].v !== null}`)

  const failed = results.filter((r) => !r.pass).length
  console.log(`\n${results.length - failed}/${results.length} cases passed`)
  if (failed > 0) process.exit(1)
}

main().catch((error) => {
  console.error('FAIL:', error && error.message ? error.message : error)
  process.exit(1)
})
