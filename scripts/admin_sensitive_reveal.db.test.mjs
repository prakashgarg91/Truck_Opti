#!/usr/bin/env node
/**
 * P1-5 — admin sensitive-field reveal: SQL-level proof on PGlite.
 *
 * Replays the full supabase/migrations chain (including
 * 20261204020000_admin_sensitive_reveal.sql), then drives
 * public.admin_reveal_sensitive_field() and public.admin_sensitive_reveals
 * through real role switching (SET ROLE + request.jwt.claims, as PostgREST does).
 *
 * Covered:
 *   - non-admin authenticated user is refused and writes no audit row
 *   - admin gets the value and exactly one audit row is written
 *   - unknown table, unknown field, empty reason and missing record are refused
 *     without an audit row
 *   - anon cannot execute the RPC
 *   - authenticated users cannot read or write the audit table directly
 *   - the audit table is append-only (UPDATE and DELETE refused)
 *
 * Not covered: PostgREST / GoTrue HTTP round-trips and the Deno edge runtime.
 * This is local DB evidence only. It never touches a live project.
 *
 * Usage:  node scripts/admin_sensitive_reveal.db.test.mjs
 * Exit 0 = every case passed. A missing PGlite install is a loud failure.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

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

// Supabase-shaped bootstrap (same platform stubs as scripts/admin_rls_proof.db.test.mjs).
const BOOTSTRAP = `
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE ROLE anon NOLOGIN NOINHERIT;
CREATE ROLE authenticated NOLOGIN NOINHERIT;
CREATE ROLE service_role NOLOGIN NOINHERIT BYPASSRLS;
CREATE SCHEMA auth;
CREATE SCHEMA storage;
CREATE SCHEMA extensions;
CREATE TABLE auth.users (
  id uuid PRIMARY KEY,
  email text,
  raw_user_meta_data jsonb DEFAULT '{}'::jsonb,
  raw_app_meta_data jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz DEFAULT now()
);
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $fn$
  SELECT nullif(current_setting('request.jwt.claims', true)::json->>'sub', '')::uuid
$fn$;
CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $fn$
  SELECT COALESCE(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb)
$fn$;
CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $fn$
  SELECT nullif(current_setting('request.jwt.claims', true)::json->>'role', '')
$fn$;
CREATE TABLE storage.buckets (
  id text PRIMARY KEY,
  name text NOT NULL,
  public boolean DEFAULT false,
  file_size_limit bigint,
  allowed_mime_types text[]
);
CREATE TABLE storage.objects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bucket_id text,
  name text,
  owner uuid,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT ALL ON storage.objects TO anon, authenticated, service_role;
GRANT ALL ON storage.buckets TO anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE plpgsql IMMUTABLE AS $fn$
  DECLARE parts text[]; BEGIN
    parts := string_to_array(name, '/');
    RETURN parts[1:array_length(parts, 1) - 1];
  END $fn$;
CREATE PUBLICATION supabase_realtime;
GRANT USAGE ON SCHEMA public, auth, storage, extensions TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
`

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

async function createDriver(userId, tag) {
  const id = uid()
  await db.query(
    `INSERT INTO public.drivers (id, user_id, full_name, phone, vehicle_type, status, is_online, pan_number,
                                 bank_account, ifsc_code, upi_id, license_number)
     VALUES ($1, $2, $3, $4, 'eicher_14ft', 'approved', true, 'ABCDE1234F',
             '50100012345678', 'HDFC0001234', 'driver.${seq}@okhdfc', 'DL0120190001234')`,
    [id, userId, `${tag} Driver`, `9${String(seq).padStart(9, '0')}`]
  )
  return id
}

async function createAgency(userId, tag) {
  const id = uid()
  await db.query(
    `INSERT INTO public.transport_agencies (id, user_id, company_name, city, status, gstin, pan_number,
                                            bank_account, ifsc_code)
     VALUES ($1, $2, $3, 'Delhi', 'approved', $4, 'ABCDE4000Q', '777700001111', 'ICIC0000777')`,
    [id, userId, `${tag} Transport Pvt Ltd`, `07ABCDE${1000 + seq}A1Z5`]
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

async function actAsSuperuser() {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, ['{}'])
}

async function auditCount() {
  await actAsSuperuser()
  return Number((await db.query(`SELECT count(*)::int AS n FROM public.admin_sensitive_reveals`)).rows[0].n)
}

async function reveal(table, id, field, reason) {
  return db.query(`SELECT public.admin_reveal_sensitive_field($1, $2, $3, $4) AS v`, [table, id, field, reason])
}

async function main() {
  await db.exec(BOOTSTRAP)
  const applied = await applyMigrations()
  record(
    'S0. migration chain replays cleanly (includes 20261204020000_admin_sensitive_reveal.sql)',
    applied.includes('20261204020000_admin_sensitive_reveal.sql'),
    `${applied.length} files`
  )

  // Fixtures (superuser).
  await actAsSuperuser()
  const adminId = await createUser('admin', 'admin')
  const ownerId = await createUser('driver-owner')
  const otherId = await createUser('other-driver')
  const agencyUserId = await createUser('agency-owner')
  const driverId = await createDriver(ownerId, 'Ravi')
  const agencyId = await createAgency(agencyUserId, 'Sharma')

  // ---- non-admin refused --------------------------------------------------
  const before0 = await auditCount()
  await actAs(otherId)
  await expectError(() => reveal('drivers', driverId, 'bank_account', 'support ticket 1'), 'Not authorized')
  await expectError(() => reveal('drivers', driverId, 'pan_number', 'support ticket 1'), 'Not authorized')
  await expectError(() => reveal('transport_agencies', agencyId, 'bank_account', 'support ticket 1'), 'Not authorized')
  record('S1. non-admin (other user) is refused for drivers and transport_agencies', true, 'Not authorized (42501)')

  await actAs(ownerId)
  await expectError(() => reveal('drivers', driverId, 'bank_account', 'checking my own row'), 'Not authorized')
  record('S2. the owner of the driver row (non-admin) is also refused', true)

  record(
    'S3. refused calls write no audit row',
    (await auditCount()) === before0,
    `audit rows before=${before0}, after=${await auditCount()}`
  )

  // ---- admin success ------------------------------------------------------
  await actAs(adminId)
  const got = await reveal('drivers', driverId, 'bank_account', 'Payout query for ticket 4411')
  record(
    'S4. admin gets the full driver bank account',
    got.rows[0].v === '50100012345678',
    `value length ${String(got.rows[0].v).length}`
  )

  const agencyPan = await reveal('transport_agencies', agencyId, 'pan_number', 'GST filing check')
  record('S5. admin gets transport_agencies.pan_number', agencyPan.rows[0].v === 'ABCDE4000Q')

  const adminRows = (
    await db.query(`SELECT admin_id, subject_table, subject_id, field, reason FROM public.admin_sensitive_reveals ORDER BY revealed_at`)
  ).rows
  record(
    'S6. each successful reveal writes exactly one audit row with admin, subject, field and reason',
    adminRows.length === 2 &&
      adminRows[0].admin_id === adminId &&
      adminRows[0].subject_table === 'drivers' &&
      adminRows[0].subject_id === driverId &&
      adminRows[0].field === 'bank_account' &&
      adminRows[0].reason === 'Payout query for ticket 4411',
    `rows=${adminRows.length}`
  )

  // ---- refused inputs, no audit row -------------------------------------
  const before1 = await auditCount()
  await actAs(adminId)
  await expectError(() => reveal('users', ownerId, 'bank_account', 'x'), 'Field is not revealable')
  await expectError(() => reveal('drivers', driverId, 'id', 'x'), 'Field is not revealable')
  await expectError(() => reveal('drivers', driverId, 'aadhaar_last4', 'x'), 'Field is not revealable')
  await expectError(() => reveal('drivers', driverId, 'bank_account; DROP TABLE drivers', 'x'), 'Field is not revealable')
  await expectError(() => reveal('transport_agencies', agencyId, 'license_number', 'x'), 'Field is not revealable')
  record('S7. unknown table and unknown field are refused', true, 'Field is not revealable (22023)')

  await expectError(() => reveal('drivers', driverId, 'bank_account', '   '), 'reason of 1 to 500')
  await expectError(() => reveal('drivers', driverId, 'bank_account', 'x'.repeat(501)), 'reason of 1 to 500')
  record('S8. empty and over-long reasons are refused', true)

  await expectError(() => reveal('drivers', uid(), 'bank_account', 'ticket 9'), 'Record not found')
  record('S9. a missing record is refused', true, 'Record not found (P0002)')

  record(
    'S10. refused inputs by an admin write no audit row',
    (await auditCount()) === before1,
    `audit rows=${before1}`
  )

  // ---- anon -----------------------------------------------------------------
  await actAsAnon()
  await expectError(() => reveal('drivers', driverId, 'bank_account', 'anon try'), 'permission denied')
  record('S11. anon cannot execute the reveal RPC', true, 'permission denied')

  // ---- audit table privileges --------------------------------------------
  await actAs(otherId)
  const nonAdminRead = (await db.query(`SELECT count(*)::int AS n FROM public.admin_sensitive_reveals`)).rows[0].n
  record('S12. a non-admin authenticated user reads zero audit rows', nonAdminRead === 0, `visible=${nonAdminRead}`)

  await expectError(
    () =>
      db.query(
        `INSERT INTO public.admin_sensitive_reveals (admin_id, subject_table, subject_id, field, reason)
         VALUES ($1, 'drivers', $2, 'bank_account', 'forged')`,
        [otherId, driverId]
      ),
    'permission denied'
  )
  record('S13. authenticated users cannot insert audit rows directly', true, 'permission denied')

  await actAs(adminId)
  await expectError(
    () => db.query(`UPDATE public.admin_sensitive_reveals SET reason = 'edited'`),
    'permission denied'
  )
  record('S14. admin cannot update audit rows (no UPDATE privilege)', true, 'permission denied')

  // Append-only trigger holds even for the superuser.
  await actAsSuperuser()
  await expectError(
    () => db.query(`UPDATE public.admin_sensitive_reveals SET reason = 'edited'`),
    'append-only'
  )
  await expectError(() => db.query(`DELETE FROM public.admin_sensitive_reveals`), 'append-only')
  record('S15. audit table is append-only (UPDATE and DELETE refused by trigger)', true)

  const failed = results.filter((r) => !r.pass).length
  console.log(`\n${results.length - failed}/${results.length} cases passed`)
  if (failed > 0) process.exit(1)
}

main().catch((error) => {
  console.error('FAIL:', error && error.message ? error.message : error)
  process.exit(1)
})
