#!/usr/bin/env node
/**
 * Rate card PIN codes (migration 20261204010000_rate_card_pincodes.sql) - local PGlite proof.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the full
 * supabase/migrations chain, then checks the PIN columns, the publish RPC (the only writer of
 * agency_tariff_versions rows) and the service-only rate lookup through the same surfaces the
 * portal uses: role switching (SET ROLE authenticated + request.jwt.claims) and SECURITY DEFINER RPCs.
 *
 * Pinned contract:
 *   - origin_pincode / destination_pincode are nullable text, CHECK ~ '^[0-9]{6}$' when set;
 *   - publish takes two trailing optional PIN arguments; blank means NULL; a malformed PIN is refused
 *     with a readable message before any row is written;
 *   - the same idempotency key with a different PIN is refused (idempotency_key_reused), a replay with the
 *     same PINs returns idempotent_replay;
 *   - the old 10-argument overload is gone (one publish function), grants are unchanged: no PUBLIC or anon
 *     execute, authenticated may execute;
 *   - rows stay immutable (UPDATE of a PIN is refused), and the finance-scope guard still holds
 *     (a user with no agency is denied);
 *   - agency_tariff_rate_at returns the PIN columns with the rate.
 *
 * Evidence class: local DB only (PGlite, single session). No hosted round-trip.
 *
 * Usage:  node scripts/rate_card_pincodes.db.test.mjs
 * Exit code 0 = every case passed; any failure exits 1. A missing PGlite install is a loud failure.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BOOTSTRAP } from './_pgliteBootstrap.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(here, '..')
const PGLITE_BASE = join(REPO_ROOT, 'frontend', 'node_modules', '@electric-sql', 'pglite')
const MIGRATIONS_DIR = join(REPO_ROOT, 'supabase', 'migrations')
const PIN_MIGRATION = '20261204010000_rate_card_pincodes.sql'
const PUBLISH_SIGNATURE = 'public.agency_tariff_version_publish(uuid,text,text,text,numeric,date,text,date,uuid,text,text,text)'

if (!existsSync(PGLITE_BASE)) {
  console.error('FAIL: PGlite not found at ' + PGLITE_BASE + ' - run `npm ci` in frontend/ first.')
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
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` - ${detail}` : ''}`)
}

function expect(cond, message) {
  if (!cond) throw new Error(message)
}

async function expectError(promise, expectedMessage) {
  try {
    await promise
  } catch (error) {
    const message = error && error.message ? error.message.split('\n')[0] : String(error)
    expect(
      message.startsWith(expectedMessage) || message.includes(expectedMessage),
      `expected error containing "${expectedMessage}", got: ${JSON.stringify(message)}`
    )
    return message
  }
  throw new Error(`expected an error "${expectedMessage}", but the call succeeded`)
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

// ---------------------------------------------------------------------------
// Migrations
// ---------------------------------------------------------------------------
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

// ---------------------------------------------------------------------------
// Fixtures (service-role equivalent: run as the postgres superuser)
// ---------------------------------------------------------------------------
let seq = 0
const uid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`

async function createUser(tag) {
  const id = uid()
  const email = `${tag}-${seq}@example.com`
  await db.query(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, $3::jsonb)`, [id, email, '{}'])
  await db.query(`INSERT INTO public.users (id, email) VALUES ($1, $2)`, [id, email])
  return id
}

async function createAgencyRow(userId, tag) {
  const id = uid()
  await db.query(
    `INSERT INTO public.transport_agencies (id, user_id, company_name, city, status, gstin, pan_number)
     VALUES ($1, $2, $3, 'Delhi', 'approved', $4, $5)`,
    [id, userId, `${tag} Transport Pvt Ltd`, `07ABCDE${1000 + seq}A1Z5`, `ABCDE${4000 + seq}Q`]
  )
  return id
}

// ---------------------------------------------------------------------------
// Role/claims switching (what PostgREST does per request)
// ---------------------------------------------------------------------------
async function actAs(sub) {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, [
    sub ? JSON.stringify({ sub, role: 'authenticated' }) : '{}',
  ])
  await db.exec('SET ROLE authenticated')
}

async function actAsService() {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, ['{}'])
}

async function rows(sql, params = []) {
  const result = await db.query(sql, params)
  return result.rows
}

/** `SELECT public.<fn>(...) AS r` returns the jsonb envelope. */
async function callRpc(call, params = []) {
  const result = await db.query(`SELECT ${call} AS r`, params)
  return result.rows[0].r
}

// ---------------------------------------------------------------------------
// The battery
// ---------------------------------------------------------------------------
async function main() {
  await db.exec(BOOTSTRAP)
  const applied = await applyMigrations()
  expect(applied.includes(PIN_MIGRATION), `${PIN_MIGRATION} missing from the migration chain`)

  let ownerId
  let agencyId
  let agreementId
  let strangerId
  let v1
  let v2

  // =========================================================================
  // A. Schema, constraints, signature and grants
  // =========================================================================
  await testCase('A1. origin_pincode and destination_pincode exist on agency_tariff_versions as nullable text', async () => {
    const cols = await rows(`
      SELECT column_name, data_type, is_nullable FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'agency_tariff_versions'
        AND column_name IN ('origin_pincode', 'destination_pincode')
      ORDER BY column_name`)
    expect(cols.length === 2, `expected 2 PIN columns, found ${cols.length}`)
    for (const c of cols) {
      expect(c.data_type === 'text', `${c.column_name} must be text, got ${c.data_type}`)
      expect(c.is_nullable === 'YES', `${c.column_name} must be nullable`)
    }
  })

  await testCase('A2. both PIN columns carry a six-digit CHECK constraint', async () => {
    const checks = await rows(`
      SELECT conname FROM pg_constraint
      WHERE conrelid = 'public.agency_tariff_versions'::regclass AND contype = 'c'
        AND conname IN ('agency_tariff_versions_origin_pincode_format', 'agency_tariff_versions_destination_pincode_format')`)
    expect(checks.length === 2, `expected 2 PIN CHECK constraints, found ${checks.length}`)
  })

  await testCase('A3. the migration is idempotent: replaying it leaves one publish function and the same columns', async () => {
    await db.exec(readFileSync(join(MIGRATIONS_DIR, PIN_MIGRATION), 'utf8'))
    const fns = await rows(`
      SELECT p.oid::regprocedure::text AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = 'agency_tariff_version_publish'`)
    expect(fns.length === 1, `expected exactly one publish overload, found ${fns.length}`)
    const expected = PUBLISH_SIGNATURE.replace('public.', '')
    expect(fns[0].sig === expected, `publish signature must be ${expected}, got ${fns[0].sig}`)
  })

  await testCase('A4. grants unchanged: no PUBLIC or anon execute on publish, authenticated may execute', async () => {
    const anon = await rows(`SELECT has_function_privilege('anon', $1, 'EXECUTE') AS ok`, [PUBLISH_SIGNATURE])
    const publicExec = await rows(`SELECT has_function_privilege('public', $1, 'EXECUTE') AS ok`, [PUBLISH_SIGNATURE])
    const authed = await rows(`SELECT has_function_privilege('authenticated', $1, 'EXECUTE') AS ok`, [PUBLISH_SIGNATURE])
    expect(anon[0].ok === false, 'anon must not execute publish')
    expect(publicExec[0].ok === false, 'PUBLIC must not execute publish')
    expect(authed[0].ok === true, 'authenticated must execute publish')
  })

  // =========================================================================
  // B. Fixtures: an approved agency owned by one user, one active client agreement
  // =========================================================================
  await testCase('B1. fixtures: owner of an approved agency creates an active client agreement', async () => {
    ownerId = await createUser('pin-owner')
    agencyId = await createAgencyRow(ownerId, 'Pin Alpha')
    strangerId = await createUser('pin-stranger')
    await actAs(ownerId)
    const env = await callRpc(`public.agency_client_agreement_create($1, $2, $3, $4)`, ['Pin Client Ltd', null, 30, 'pin-agreement-1'])
    expect(env && env.ok === true, `agreement create failed: ${JSON.stringify(env)}`)
    agreementId = env.agreement.id
  })

  // =========================================================================
  // C. Publish with PIN codes
  // =========================================================================
  await testCase('C1. publish with both PINs stores them and returns them in the tariff', async () => {
    await actAs(ownerId)
    const env = await callRpc(
      `public.agency_tariff_version_publish($1, 'Delhi', 'Mumbai', 'per_trip', 45000.00, '2026-11-01', 'eicher_14ft', NULL, NULL, 'pin-t1', '110001', '400001')`,
      [agreementId]
    )
    expect(env && env.ok === true && env.state === 'published', `publish failed: ${JSON.stringify(env)}`)
    expect(env.tariff.origin_pincode === '110001', `origin_pincode not returned: ${env.tariff.origin_pincode}`)
    expect(env.tariff.destination_pincode === '400001', `destination_pincode not returned: ${env.tariff.destination_pincode}`)
    v1 = env.tariff.id
  })

  await testCase('C2. publish without PINs (the old call shape) stores NULL PINs', async () => {
    await actAs(ownerId)
    const env = await callRpc(
      `public.agency_tariff_version_publish($1, 'Pune', 'Goa', 'per_trip', 1200.00, '2026-11-01', NULL, NULL, NULL, 'pin-t-nopin')`,
      [agreementId]
    )
    expect(env && env.ok === true, `publish without PINs failed: ${JSON.stringify(env)}`)
    expect(env.tariff.origin_pincode === null && env.tariff.destination_pincode === null, 'PINs must be NULL when not given')
  })

  await testCase('C3. blank PIN strings are stored as NULL, not as an empty string', async () => {
    await actAs(ownerId)
    const env = await callRpc(
      `public.agency_tariff_version_publish($1, 'Nagpur', 'Indore', 'per_trip', 900.00, '2026-11-01', NULL, NULL, NULL, 'pin-t-blank', '   ', '')`,
      [agreementId]
    )
    expect(env && env.ok === true, `publish with blank PINs failed: ${JSON.stringify(env)}`)
    expect(env.tariff.origin_pincode === null && env.tariff.destination_pincode === null, 'blank PINs must become NULL')
  })

  await testCase('C4. a malformed origin PIN is refused by the RPC before any row is written', async () => {
    await actAs(ownerId)
    const before = (await rows(`SELECT count(*)::int AS n FROM public.agency_tariff_versions WHERE agreement_id = $1`, [agreementId]))[0].n
    await expectError(
      db.query(`SELECT public.agency_tariff_version_publish($1, 'Kochi', 'Chennai', 'per_trip', 700.00, '2026-11-01', NULL, NULL, NULL, 'pin-t-bad1', '11000', '600001')`, [agreementId]),
      'Origin PIN code must be 6 digits.'
    )
    const after = (await rows(`SELECT count(*)::int AS n FROM public.agency_tariff_versions WHERE agreement_id = $1`, [agreementId]))[0].n
    expect(before === after, `a refused publish must not write a row (before ${before}, after ${after})`)
  })

  await testCase('C5. a letter in the destination PIN is refused with the destination message', async () => {
    await actAs(ownerId)
    await expectError(
      db.query(`SELECT public.agency_tariff_version_publish($1, 'Kochi', 'Chennai', 'per_trip', 700.00, '2026-11-01', NULL, NULL, NULL, 'pin-t-bad2', '682001', '60000A')`, [agreementId]),
      'Destination PIN code must be 6 digits.'
    )
  })

  await testCase('C6. the table CHECK also refuses a malformed PIN written outside the RPC', async () => {
    await actAsService()
    await expectError(
      db.query(`UPDATE public.agency_tariff_versions SET origin_pincode = '12345' WHERE id = $1`, [v1]),
      'immutable'
    )
    await expectError(
      db.query(`
        INSERT INTO public.agency_tariff_versions (agency_id, agreement_id, origin_label, origin_key, destination_label, destination_key,
          vehicle_key, rate_basis, rate_amount, effective_from, version_no, idempotency_key, origin_pincode)
        VALUES ($1, $2, 'X', 'x', 'Y', 'y', '*', 'per_trip', 1, '2026-11-01', 1, 'pin-raw-bad', '12345')`, [agencyId, agreementId]),
      'agency_tariff_versions_origin_pincode_format'
    )
  })

  // =========================================================================
  // D. Idempotency with PIN codes
  // =========================================================================
  await testCase('D1. replay with the same PINs returns idempotent_replay', async () => {
    await actAs(ownerId)
    const env = await callRpc(
      `public.agency_tariff_version_publish($1, 'Delhi', 'Mumbai', 'per_trip', 45000.00, '2026-11-01', 'eicher_14ft', NULL, NULL, 'pin-t1', '110001', '400001')`,
      [agreementId]
    )
    expect(env && env.ok === true && env.state === 'idempotent_replay', `expected idempotent_replay, got ${JSON.stringify(env)}`)
  })

  await testCase('D2. same idempotency key with a different PIN is refused (idempotency_key_reused)', async () => {
    await actAs(ownerId)
    const env = await callRpc(
      `public.agency_tariff_version_publish($1, 'Delhi', 'Mumbai', 'per_trip', 45000.00, '2026-11-01', 'eicher_14ft', NULL, NULL, 'pin-t1', '110002', '400001')`,
      [agreementId]
    )
    expect(env && env.ok === false && env.error === 'idempotency_key_reused', `expected idempotency_key_reused, got ${JSON.stringify(env)}`)
  })

  // =========================================================================
  // E. Revision with PIN codes, rate lookup, immutability
  // =========================================================================
  await testCase('E1. a revision supersedes v1 and carries the PIN codes (version 2)', async () => {
    await actAs(ownerId)
    const env = await callRpc(
      `public.agency_tariff_version_publish($1, 'Delhi', 'Mumbai', 'per_trip', 48000.00, '2026-12-01', 'eicher_14ft', NULL, $2, 'pin-t2', '110001', '400001')`,
      [agreementId, v1]
    )
    expect(env && env.ok === true && env.state === 'published', `revision failed: ${JSON.stringify(env)}`)
    expect(env.tariff.version_no === 2, `version_no must be 2, got ${env.tariff.version_no}`)
    expect(env.tariff.origin_pincode === '110001' && env.tariff.destination_pincode === '400001', 'revision must keep the PINs')
    v2 = env.tariff.id
  })

  await testCase('E2. the service lookup returns the PIN columns with the rate in force on the date', async () => {
    await actAsService()
    const at = await rows(
      `SELECT id, rate_amount, origin_pincode, destination_pincode FROM public.agency_tariff_rate_at($1, 'Delhi', 'Mumbai', 'eicher_14ft', '2026-12-15'::date)`,
      [agreementId]
    )
    expect(at.length === 1, `expected one rate in force, got ${at.length}`)
    expect(at[0].id === v2, `expected version 2 in force on 2026-12-15, got ${at[0].id}`)
    expect(at[0].origin_pincode === '110001' && at[0].destination_pincode === '400001', 'lookup must return the PINs')
    const before = await rows(
      `SELECT id, origin_pincode FROM public.agency_tariff_rate_at($1, 'Delhi', 'Mumbai', 'eicher_14ft', '2026-11-15'::date)`,
      [agreementId]
    )
    expect(before.length === 1 && before[0].id === v1, 'version 1 must be in force on 2026-11-15')
  })

  await testCase('E3. published rows stay immutable: an UPDATE of a PIN is refused', async () => {
    await actAsService()
    await expectError(
      db.query(`UPDATE public.agency_tariff_versions SET destination_pincode = '400002' WHERE id = $1`, [v1]),
      'immutable'
    )
  })

  // =========================================================================
  // F. Guards preserved from 20261012000000
  // =========================================================================
  await testCase('F1. a user with no agency is denied publish (finance-scope guard preserved)', async () => {
    await actAs(strangerId)
    const result = await db.query(
      `SELECT public.agency_tariff_version_publish($1, 'Delhi', 'Pune', 'per_trip', 1000.00, '2027-01-01', NULL, NULL, NULL, 'pin-stranger', '110001', '411001')`,
      [agreementId]
    ).then(() => null, (error) => error.message)
    expect(result !== null, 'a user with no agency must not publish')
  })

  await actAsService()
  const failed = results.filter((r) => !r.pass)
  console.log('')
  console.log(`${results.length - failed.length}/${results.length} cases passed`)
  if (failed.length > 0) {
    console.error(`FAIL: ${failed.length} case(s) failed`)
    process.exit(1)
  }
  process.exit(0)
}

main().catch((error) => {
  console.error('FAIL: harness error:', error && error.message ? error.message : error)
  process.exit(1)
})
