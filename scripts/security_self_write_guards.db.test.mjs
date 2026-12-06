#!/usr/bin/env node
/**
 * Self-write guards and API-role privileges (launch security audit P0-1, P1-1, P1-3) — PGlite battery.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the full
 * supabase/migrations chain (including 20261202020000_security_self_write_guards.sql) and acts the way
 * PostgREST does per request: `SET ROLE authenticated` with `request.jwt.claims` set to the caller's sub,
 * `SET ROLE anon` for anonymous calls, `SET ROLE service_role` for service-role calls, and plain superuser
 * for seeding and for SECURITY DEFINER owner-context checks.
 *
 * Covered rules:
 *   - drivers (direct API callers only): a non-admin owner may not change status, user_id, approved_by,
 *     approved_at, rejection_reason, rating or total_trips; owner writes to phone, home_city and is_online
 *     still work; a direct INSERT must be pending with no approval, rating or trip fields.
 *   - admin (public.is_admin_user(auth.uid())) may change every protected column.
 *   - service_role and a SECURITY DEFINER function owned by the migration owner are not direct callers and
 *     may change the protected columns.
 *   - users: a non-admin may not change or set login_id (no client path writes it). phone_verified and email
 *     stay writable by the client (the sign-in profile sync writes them). role stays guarded by the
 *     pre-existing guard_user_role_mutations.
 *   - privileges: anon and authenticated hold no TRUNCATE, REFERENCES or TRIGGER on public tables (also for
 *     tables created later through the default privileges); anon holds no INSERT/UPDATE/DELETE on public
 *     tables except contact_inquiries INSERT, which the public contact form needs.
 *   - unchanged behaviour: anon reads catalogue tables; cross-tenant driver rows stay invisible.
 *
 * Evidence class: local DB only (PGlite, single session). Hosted PostgREST / GoTrue behaviour is NOT covered.
 *
 * Usage:  node scripts/security_self_write_guards.db.test.mjs   (from the repo root)
 * Exit 0 = every case passed; any failure exits 1. A missing PGlite install is a loud failure.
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

// Annotate failures with the offending SQL so a harness error is diagnosable.
const rawQuery = db.query.bind(db)
const rawExec = db.exec.bind(db)
db.query = async (sql, params) => {
  try {
    return await rawQuery(sql, params)
  } catch (error) {
    error.message = `${error.message} [SQL: ${String(sql).replace(/\s+/g, ' ').trim().slice(0, 140)}]`
    throw error
  }
}
db.exec = async (sql) => {
  try {
    return await rawExec(sql)
  } catch (error) {
    error.message = `${error.message} [SQL: ${String(sql).replace(/\s+/g, ' ').trim().slice(0, 140)}]`
    throw error
  }
}

const results = []

function record(name, pass, detail = '') {
  results.push({ name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}

function expect(cond, message) {
  if (!cond) throw new Error(message)
}

/** First line of an error message with the harness's [SQL: ...] annotation removed. */
function firstLine(error) {
  const raw = error && error.message ? error.message : String(error)
  return raw.split('\n')[0].split(' [SQL:')[0].trim()
}

/** Passes only if the promise rejects with SQLSTATE `code` and a message containing `fragment`. */
async function expectRaises(promise, code, fragment) {
  try {
    await promise
  } catch (error) {
    const message = firstLine(error)
    expect(error.code === code, `expected SQLSTATE ${code}, got ${error.code || 'none'}: ${JSON.stringify(message)}`)
    expect(message.includes(fragment), `expected an error containing "${fragment}", got: ${JSON.stringify(message)}`)
    return message
  }
  throw new Error(`expected SQLSTATE ${code} ("${fragment}"), but the statement succeeded`)
}

/** Per-case resilience: a failing case records FAIL and the battery keeps running. */
async function testCase(name, fn) {
  try {
    await fn()
    record(name, true)
  } catch (error) {
    const message = error && error.message ? error.message.split('\n')[0].slice(0, 240) : String(error)
    record(name, false, message)
  }
}

/** Runs every sub-check and reports ALL failing ones in one case. */
async function gather(checks) {
  const failures = []
  for (const [label, fn] of checks) {
    try {
      await fn()
    } catch (error) {
      failures.push(`${label}: ${firstLine(error)}`)
    }
  }
  if (failures.length) throw new Error(failures.join(' ; '))
}

// ---------------------------------------------------------------------------
// Role switching (what PostgREST does per request)
// ---------------------------------------------------------------------------
async function resetToSuperuser() {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', '{}', false)`)
}

/** Superuser seed / owner-context statement (no role switch, no JWT). */
async function su(sql, params = []) {
  await resetToSuperuser()
  return db.query(sql, params)
}

async function suRows(sql, params = []) {
  return (await su(sql, params)).rows
}

/** Runs a statement as `role` with the given JWT sub. Returns rows, or rethrows the SQL error. */
async function asRole(role, sql, params = [], sub = null) {
  await resetToSuperuser()
  await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, [
    sub ? JSON.stringify({ sub, role }) : '{}',
  ])
  await db.exec(`SET ROLE ${role}`)
  try {
    return await db.query(sql, params)
  } finally {
    await resetToSuperuser()
  }
}

const asUser = (sub, sql, params) => asRole('authenticated', sql, params, sub)
const asAnon = (sql, params) => asRole('anon', sql, params, null)
const asService = (sql, params) => asRole('service_role', sql, params, null)

// ---------------------------------------------------------------------------
// Migrations
// ---------------------------------------------------------------------------
async function applyMigrations() {
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
  if (!files.includes('20261202020000_security_self_write_guards.sql')) {
    throw new Error('migration 20261202020000_security_self_write_guards.sql is missing')
  }
  // The Supabase-shaped roles/schemas the platform pre-creates.
  await db.exec(BOOTSTRAP)
  for (const file of files) {
    try {
      await db.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'))
    } catch (error) {
      throw new Error(`migration ${file} failed: ${firstLine(error)}`)
    }
  }
  return files
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
const ADMIN = '00000000-0000-4000-a000-0000000000a1'
const DRIVER_A = '00000000-0000-4000-a000-0000000000d1'
const DRIVER_B = '00000000-0000-4000-a000-0000000000d2'
const NEW_DRIVER = '00000000-0000-4000-a000-0000000000d3'
const NEW_DRIVER_ROW = '00000000-0000-4000-a000-0000000000e3'
// AUTH-3 (20261211010000): one driver row per account, so the admin-created row needs its own account.
const ADMIN_CREATED = '00000000-0000-4000-a000-0000000000d4'
const DRIVER_A_ROW = '00000000-0000-4000-a000-0000000000e1'
const DRIVER_B_ROW = '00000000-0000-4000-a000-0000000000e2'

async function seedFixtures() {
  for (const [id, email] of [
    [ADMIN, 'admin@invalid.test'],
    [DRIVER_A, 'driver-a@invalid.test'],
    [DRIVER_B, 'driver-b@invalid.test'],
    [NEW_DRIVER, 'driver-new@invalid.test'],
    [ADMIN_CREATED, 'driver-admin-created@invalid.test'],
  ]) {
    await su(`INSERT INTO auth.users (id, email) VALUES ($1, $2)`, [id, email])
  }
  // Profile rows: the role guard is bypassed here because the session is the superuser (auth.uid() null).
  await su(`INSERT INTO public.users (id, email, name, role) VALUES ($1, 'admin@invalid.test', 'Admin', 'admin')`, [ADMIN])
  await su(`INSERT INTO public.users (id, email, name) VALUES ($1, 'driver-a@invalid.test', 'Driver A')`, [DRIVER_A])
  await su(`INSERT INTO public.users (id, email, name) VALUES ($1, 'driver-b@invalid.test', 'Driver B')`, [DRIVER_B])
  await su(`INSERT INTO public.users (id, email, name) VALUES ($1, 'driver-new@invalid.test', 'Driver New')`, [NEW_DRIVER])
  // Driver rows start pending, as the registration page creates them.
  for (const [row, user, name] of [
    [DRIVER_A_ROW, DRIVER_A, 'Driver A'],
    [DRIVER_B_ROW, DRIVER_B, 'Driver B'],
  ]) {
    await su(
      `INSERT INTO public.drivers (id, user_id, full_name, phone, pan_number, vehicle_type, home_city, status)
       VALUES ($1, $2, $3, '9000000001', 'ABCDE1234F', 'tata_407', 'Pune', 'pending')`,
      [row, user, name]
    )
  }
}

// ---------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------
try {
  await applyMigrations()
  await seedFixtures()
} catch (error) {
  console.error(`FAIL: ${firstLine(error)}`)
  process.exit(1)
}

// --- drivers: owner direct writes --------------------------------------------
await testCase('D01 driver cannot approve own row (status pending -> approved) — 42501', async () => {
  await expectRaises(
    asUser(DRIVER_A, `UPDATE public.drivers SET status = 'approved', approved_at = now() WHERE id = $1`, [DRIVER_A_ROW]),
    '42501',
    'Only admins can set driver approval'
  )
  const [row] = await suRows(`SELECT status, approved_at FROM public.drivers WHERE id = $1`, [DRIVER_A_ROW])
  expect(row.status === 'pending' && row.approved_at === null, `row changed: ${JSON.stringify(row)}`)
})

await testCase('D02 driver cannot change status to any other value (rejected, suspended) — 42501', async () => {
  await gather([
    ['rejected', () => expectRaises(
      asUser(DRIVER_A, `UPDATE public.drivers SET status = 'rejected' WHERE id = $1`, [DRIVER_A_ROW]), '42501', 'Only admins')],
    ['suspended', () => expectRaises(
      asUser(DRIVER_A, `UPDATE public.drivers SET status = 'suspended' WHERE id = $1`, [DRIVER_A_ROW]), '42501', 'Only admins')],
  ])
})

await testCase('D03 driver cannot set rating, total_trips, approved_by, rejection_reason — 42501', async () => {
  await gather([
    ['rating', () => expectRaises(asUser(DRIVER_A, `UPDATE public.drivers SET rating = 5 WHERE id = $1`, [DRIVER_A_ROW]), '42501', 'Only admins')],
    ['total_trips', () => expectRaises(asUser(DRIVER_A, `UPDATE public.drivers SET total_trips = 99 WHERE id = $1`, [DRIVER_A_ROW]), '42501', 'Only admins')],
    ['approved_by', () => expectRaises(asUser(DRIVER_A, `UPDATE public.drivers SET approved_by = $2 WHERE id = $1`, [DRIVER_A_ROW, DRIVER_A]), '42501', 'Only admins')],
    ['rejection_reason', () => expectRaises(asUser(DRIVER_A, `UPDATE public.drivers SET rejection_reason = 'x' WHERE id = $1`, [DRIVER_A_ROW]), '42501', 'Only admins')],
    ['user_id', () => expectRaises(asUser(DRIVER_A, `UPDATE public.drivers SET user_id = $2 WHERE id = $1`, [DRIVER_A_ROW, DRIVER_B]), '42501', 'Only admins')],
  ])
})

await testCase('D04 driver still updates own phone, home_city and is_online (no protected column) — ok', async () => {
  await asUser(DRIVER_A, `UPDATE public.drivers SET phone = '9000000011', home_city = 'Mumbai', is_online = true WHERE id = $1`, [DRIVER_A_ROW])
  const [row] = await suRows(`SELECT phone, home_city, is_online, status FROM public.drivers WHERE id = $1`, [DRIVER_A_ROW])
  expect(row.phone === '9000000011' && row.home_city === 'Mumbai' && row.is_online === true, `write not applied: ${JSON.stringify(row)}`)
  expect(row.status === 'pending', `status moved: ${row.status}`)
})

await testCase('D05 driver may write a no-op update of a protected column with its current value — ok', async () => {
  // IS DISTINCT FROM: setting status to the value it already has is not a change.
  await asUser(DRIVER_A, `UPDATE public.drivers SET status = 'pending', rating = 0 WHERE id = $1`, [DRIVER_A_ROW])
  const [row] = await suRows(`SELECT status FROM public.drivers WHERE id = $1`, [DRIVER_A_ROW])
  expect(row.status === 'pending', `status: ${row.status}`)
})

await testCase('D06 driver cannot update another driver row (RLS hides it; no change) — isolation unchanged', async () => {
  const res = await asUser(DRIVER_B, `UPDATE public.drivers SET is_online = true WHERE id = $1`, [DRIVER_A_ROW])
  expect(res.rowCount === 0, `rows touched: ${res.rowCount}`)
  const rows = (await asUser(DRIVER_B, `SELECT id FROM public.drivers WHERE id = $1`, [DRIVER_A_ROW])).rows
  expect(rows.length === 0, 'driver B reads driver A row')
})

// --- drivers: owner direct inserts -------------------------------------------
await testCase('D07 driver inserts own row as pending — ok (registration path)', async () => {
  await asUser(
    NEW_DRIVER,
    `INSERT INTO public.drivers (id, user_id, full_name, phone, pan_number, vehicle_type, home_city, bank_account, ifsc_code, status)
     VALUES ($1, $2, 'Driver New', '9000000003', 'ABCDE1234F', 'tata_407', 'Pune', '123', 'ABCD0000001', 'pending')`,
    [NEW_DRIVER_ROW, NEW_DRIVER]
  )
  const [row] = await suRows(`SELECT status, rating, total_trips FROM public.drivers WHERE id = $1`, [NEW_DRIVER_ROW])
  expect(row.status === 'pending', `status ${row.status}`)
})

await testCase('D08 driver inserts own row as approved — 42501', async () => {
  await expectRaises(
    asUser(
      NEW_DRIVER,
      `INSERT INTO public.drivers (user_id, full_name, phone, pan_number, vehicle_type, status)
       VALUES ($1, 'Self Approved', '9000000004', 'ABCDE1234F', 'tata_407', 'approved')`,
      [NEW_DRIVER]
    ),
    '42501',
    'Only admins can set driver approval'
  )
})

await testCase('D09 driver inserts own row with approved_by, rating or total_trips set — 42501', async () => {
  await gather([
    ['rating', () => expectRaises(asUser(NEW_DRIVER, `INSERT INTO public.drivers (user_id, full_name, phone, pan_number, vehicle_type, status, rating) VALUES ($1, 'X', '1', 'ABCDE1234F', 'tata_407', 'pending', 4.9)`, [NEW_DRIVER]), '42501', 'Only admins')],
    ['total_trips', () => expectRaises(asUser(NEW_DRIVER, `INSERT INTO public.drivers (user_id, full_name, phone, pan_number, vehicle_type, status, total_trips) VALUES ($1, 'X', '1', 'ABCDE1234F', 'tata_407', 'pending', 40)`, [NEW_DRIVER]), '42501', 'Only admins')],
    ['approved_by', () => expectRaises(asUser(NEW_DRIVER, `INSERT INTO public.drivers (user_id, full_name, phone, pan_number, vehicle_type, status, approved_by) VALUES ($1, 'X', '1', 'ABCDE1234F', 'tata_407', 'pending', $1)`, [NEW_DRIVER]), '42501', 'Only admins')],
  ])
})

// --- drivers: admin, service role, SECURITY DEFINER ---------------------------
await testCase('D10 admin changes status, approved_by and approved_at on any driver — ok', async () => {
  await asUser(
    ADMIN,
    `UPDATE public.drivers SET status = 'approved', approved_by = $2, approved_at = now(), rejection_reason = NULL WHERE id = $1`,
    [DRIVER_A_ROW, ADMIN]
  )
  const [row] = await suRows(`SELECT status, approved_by FROM public.drivers WHERE id = $1`, [DRIVER_A_ROW])
  expect(row.status === 'approved' && row.approved_by === ADMIN, `admin approve not applied: ${JSON.stringify(row)}`)
  // Admin may also send an approved driver back to pending (suspend/revert path).
  await asUser(ADMIN, `UPDATE public.drivers SET status = 'pending' WHERE id = $1`, [DRIVER_A_ROW])
  const [back] = await suRows(`SELECT status FROM public.drivers WHERE id = $1`, [DRIVER_A_ROW])
  expect(back.status === 'pending', `admin revert not applied: ${back.status}`)
})

await testCase('D11 admin inserts a driver row already approved — ok', async () => {
  await asUser(
    ADMIN,
    `INSERT INTO public.drivers (user_id, full_name, phone, pan_number, vehicle_type, status, approved_by, approved_at)
     VALUES ($1, 'Admin Created', '9000000005', 'ABCDE1234F', 'tata_407', 'approved', $2, now())`,
    [ADMIN_CREATED, ADMIN]
  )
})

await testCase('D12 service_role (edge functions) changes status and rating — ok', async () => {
  await asService(`UPDATE public.drivers SET status = 'approved', approved_at = now() WHERE id = $1`, [DRIVER_B_ROW])
  await asService(`UPDATE public.drivers SET rating = 4.5, total_trips = 7 WHERE id = $1`, [DRIVER_B_ROW])
  const [row] = await suRows(`SELECT status, rating, total_trips FROM public.drivers WHERE id = $1`, [DRIVER_B_ROW])
  expect(row.status === 'approved' && Number(row.rating) === 4.5 && row.total_trips === 7, `service write not applied: ${JSON.stringify(row)}`)
})

await testCase('D13 SECURITY DEFINER function owned by the migration owner changes status — ok (not a direct caller)', async () => {
  // Mirrors the trip RPCs (persist_driver_job_offer_progress, atomic_job_offer_response): definer-owned,
  // so current_user inside the function is the owner and the guard passes.
  await su(`CREATE OR REPLACE FUNCTION public.zz_test_definer_driver_progress(p_driver uuid)
            RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $fn$
            DECLARE v integer;
            BEGIN
              UPDATE public.drivers SET total_trips = COALESCE(total_trips, 0) + 1, status = 'suspended'
              WHERE id = p_driver RETURNING total_trips INTO v;
              RETURN v;
            END $fn$`)
  const res = await asUser(DRIVER_A, `SELECT public.zz_test_definer_driver_progress($1) AS v`, [DRIVER_A_ROW])
  expect(Number(res.rows[0].v) >= 1, `definer write not applied: ${JSON.stringify(res.rows[0])}`)
  const [row] = await suRows(`SELECT status FROM public.drivers WHERE id = $1`, [DRIVER_A_ROW])
  expect(row.status === 'suspended', `definer status not applied: ${row.status}`)
})

// --- users: login_id, phone_verified, email, role -----------------------------
await testCase('U01 non-admin cannot set or change own login_id — 42501', async () => {
  await gather([
    ['set', () => expectRaises(asUser(DRIVER_A, `UPDATE public.users SET login_id = 'driver.a' WHERE id = $1`, [DRIVER_A]), '42501', 'Only admins can change a login ID')],
    ['insert with login_id', () => expectRaises(
      asUser(NEW_DRIVER, `INSERT INTO public.users (id, email, login_id) VALUES ($1, 'x@invalid.test', 'taken')`, [NEW_DRIVER]),
      '42501',
      'Only admins can set a login ID'
    )],
  ])
})

await testCase('U02 admin sets login_id on own row — ok', async () => {
  // users has no admin UPDATE policy for other users (RLS), so the admin path is exercised on the admin row.
  await asUser(ADMIN, `UPDATE public.users SET login_id = 'admin-root' WHERE id = $1`, [ADMIN])
  const [row] = await suRows(`SELECT login_id FROM public.users WHERE id = $1`, [ADMIN])
  expect(row.login_id === 'admin-root', `login_id: ${row.login_id}`)
})

await testCase('U03 non-admin sign-in profile sync (upsert of phone_verified and email) still works — ok', async () => {
  // syncUserProfile (frontend/src/stores/authStore.ts): phone_verified is derived from the client session,
  // so it is deliberately NOT guarded.
  await asUser(
    DRIVER_A,
    `INSERT INTO public.users (id, email, name, phone, phone_verified, google_linked)
     VALUES ($1, 'driver-a@invalid.test', 'Driver A', '9000000001', true, false)
     ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, phone = EXCLUDED.phone, phone_verified = EXCLUDED.phone_verified`,
    [DRIVER_A]
  )
  const [row] = await suRows(`SELECT phone_verified, role, login_id FROM public.users WHERE id = $1`, [DRIVER_A])
  expect(row.phone_verified === true, `phone_verified: ${row.phone_verified}`)
  expect(row.role === 'user', `role: ${row.role}`)
  // normalize_user_login_id (BEFORE trigger, runs after this guard) derives login_id from the email.
  expect(row.login_id === 'driver-a', `login_id: ${row.login_id}`)
})

await testCase('U04 non-admin cannot change own role (pre-existing guard_user_role_mutations) — P0001', async () => {
  // The pre-existing guard raises without an SQLSTATE (P0001); asserted as-is, not re-coded here.
  await expectRaises(asUser(DRIVER_A, `UPDATE public.users SET role = 'admin' WHERE id = $1`, [DRIVER_A]), 'P0001', 'Only admins can change roles')
})

// --- table privileges ---------------------------------------------------------
await testCase('P01 anon and authenticated cannot TRUNCATE any public table — 42501', async () => {
  await gather([
    ['anon trucks', () => expectRaises(asAnon(`TRUNCATE public.trucks`), '42501', 'permission denied')],
    ['authenticated drivers', () => expectRaises(asUser(ADMIN, `TRUNCATE public.drivers`), '42501', 'permission denied')],
    ['authenticated users', () => expectRaises(asUser(DRIVER_A, `TRUNCATE public.users`), '42501', 'permission denied')],
  ])
  const [n] = await suRows(`SELECT count(*)::int AS n FROM public.drivers`)
  expect(n.n >= 4, `drivers rows lost: ${n.n}`)
})

await testCase('P02 TRUNCATE, REFERENCES and TRIGGER are revoked from anon and authenticated on existing tables', async () => {
  const offenders = []
  const rows = await suRows(
    `SELECT c.relname AS t,
            has_table_privilege('anon', c.oid, 'TRUNCATE') AS anon_trunc,
            has_table_privilege('authenticated', c.oid, 'TRUNCATE') AS auth_trunc,
            has_table_privilege('anon', c.oid, 'REFERENCES') AS anon_ref,
            has_table_privilege('authenticated', c.oid, 'REFERENCES') AS auth_ref,
            has_table_privilege('anon', c.oid, 'TRIGGER') AS anon_trg,
            has_table_privilege('authenticated', c.oid, 'TRIGGER') AS auth_trg
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v')`
  )
  for (const r of rows) {
    if (r.anon_trunc || r.auth_trunc || r.anon_ref || r.auth_ref || r.anon_trg || r.auth_trg) offenders.push(r.t)
  }
  expect(rows.length > 50, `too few public tables checked: ${rows.length}`)
  expect(offenders.length === 0, `still granted on: ${offenders.join(', ')}`)
})

await testCase('P03 default privileges: a table created later has no TRUNCATE, REFERENCES or TRIGGER for API roles', async () => {
  await su(`CREATE TABLE public.zz_probe_future (id int primary key)`)
  const [r] = await suRows(
    `SELECT has_table_privilege('anon', 'public.zz_probe_future', 'TRUNCATE') AS a_t,
            has_table_privilege('authenticated', 'public.zz_probe_future', 'TRUNCATE') AS u_t,
            has_table_privilege('anon', 'public.zz_probe_future', 'REFERENCES') AS a_r,
            has_table_privilege('authenticated', 'public.zz_probe_future', 'REFERENCES') AS u_r,
            has_table_privilege('anon', 'public.zz_probe_future', 'TRIGGER') AS a_g,
            has_table_privilege('authenticated', 'public.zz_probe_future', 'TRIGGER') AS u_g`
  )
  expect(!r.a_t && !r.u_t && !r.a_r && !r.u_r && !r.a_g && !r.u_g, `future table grants: ${JSON.stringify(r)}`)
})

await testCase('P04 anon holds no INSERT, UPDATE or DELETE on PII and business tables — 42501', async () => {
  await gather([
    ['anon insert drivers', () => expectRaises(
      asAnon(`INSERT INTO public.drivers (user_id, full_name, phone, pan_number, vehicle_type) VALUES (NULL, 'x', '1', 'ABCDE1234F', 'tata_407')`), '42501', 'permission denied')],
    ['anon update users', () => expectRaises(asAnon(`UPDATE public.users SET name = 'x'`), '42501', 'permission denied')],
    ['anon delete shipments', () => expectRaises(asAnon(`DELETE FROM public.shipments`), '42501', 'permission denied')],
    ['anon insert customers', () => expectRaises(asAnon(`INSERT INTO public.customers (name) VALUES ('x')`), '42501', 'permission denied')],
  ])
})

await testCase('P05 anon can still INSERT into contact_inquiries (public form) — ok', async () => {
  await asAnon(
    `INSERT INTO public.contact_inquiries (name, email, message) VALUES ('Visitor', 'visitor@invalid.test', 'Hello')`
  )
  const [n] = await suRows(`SELECT count(*)::int AS n FROM public.contact_inquiries WHERE email = 'visitor@invalid.test'`)
  expect(n.n === 1, `inquiry rows: ${n.n}`)
})

await testCase('P06 anon can still read the catalogue tables (cartons, trucks, subscription_plans) — ok', async () => {
  for (const t of ['cartons', 'trucks', 'subscription_plans']) {
    const r = await asAnon(`SELECT count(*)::int AS n FROM public.${t}`)
    expect(r.rows[0].n > 0, `anon reads 0 rows from ${t}`)
  }
})

// Anon reads are refused either by RLS (0 rows) or, for drivers since 20261204040000 (P1-5 M2), by the table
// privilege itself (permission denied). Either way anon sees no row.
await testCase('P07 anon reads no driver or user rows (RLS 0 rows, or permission denied on drivers after the P1-5 lockdown)', async () => {
  const readCount = async (table) => {
    try {
      const r = await asAnon(`SELECT count(*)::int AS n FROM public.${table}`)
      expect(r.rows[0].n === 0, `anon sees ${table}=${r.rows[0].n}`)
      return `${table}=0`
    } catch (e) {
      expect(/permission denied/.test(e.message), `anon ${table} read failed for another reason: ${e.message}`)
      return `${table}: permission denied`
    }
  }
  await readCount('drivers')
  await readCount('users')
})

// Summary
const passed = results.filter((r) => r.pass).length
console.log(`\n${passed}/${results.length} cases passed`)
await db.close()
process.exit(passed === results.length ? 0 : 1)
