#!/usr/bin/env node
/**
 * AUTH-3 (gap audit, auth.md): a second registration submit created a second transport_agencies or drivers row for
 * the same account, and the role lookup then failed on "multiple rows". This battery proves the additive migration
 * 20261211010000_one_profile_per_user.sql.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the full supabase/migrations chain
 * and inserts the way PostgREST does per request: `SET ROLE authenticated` with `request.jwt.claims`.
 *
 * Contract under test:
 *   - UI-shaped: the same signed-in user inserting the registration payload twice gets one row; the second insert
 *     fails with SQLSTATE 23505 and agency_profile_exists / driver_profile_exists.
 *   - Two different users each register once.
 *   - A non-admin writing another account's row gets the RLS refusal, not a hint that the account has a profile;
 *     an admin cannot add a second row either.
 *   - Rows with a NULL user_id are not restricted; re-pointing a row to a user who already has one is refused.
 *   - Existing duplicates are tolerated: they stay, can still be edited, and re-running the migration over them
 *     succeeds without creating the unique index or deleting any row.
 *   - On a clean database the partial unique indexes exist.
 *   - A SECURITY DEFINER caller writing for another account is still checked (it bypasses RLS).
 *   - The guard functions are SECURITY INVOKER (current_user is the caller), pin search_path and are not
 *     executable by anon or authenticated.
 *
 * Evidence class: local DB only (PGlite, single session). No hosted PostgREST behaviour.
 *
 * Usage:  node scripts/one_profile_per_user.db.test.mjs   (from the repo root)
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

let seq = 0
const uid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`

async function actAs(sub) {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, [
    sub ? JSON.stringify({ sub, role: 'authenticated' }) : '{}',
  ])
  await db.exec('SET ROLE authenticated')
}

async function actAsService() {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', '{}', false)`)
}

async function asUser(userId, sql, params = []) {
  await actAs(userId)
  try {
    return await db.query(sql, params)
  } finally {
    await actAsService()
  }
}

async function su(sql, params = []) {
  await actAsService()
  return db.query(sql, params)
}

async function createUser(tag) {
  const id = uid()
  const email = `${tag}-${seq}@example.com`
  await su(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, '{}'::jsonb)`, [id, email])
  await su(`INSERT INTO public.users (id, email) VALUES ($1, $2)`, [id, email])
  return id
}


const MIGRATION = '20261211010000_one_profile_per_user.sql'

async function sqlstateOf(fn) {
  try {
    await fn()
    return null
  } catch (error) {
    return { code: error.code, message: firstLine(error) }
  }
}

let panN = 1000
function agencyPayload(userId, tag) {
  // The shape AgencyRegisterPage sends through agencyRegistrationApi.register.
  return [userId, `${tag} Transport`, `TL-${tag}`, `ABCDE${++panN}F`, 'Ravi', '9876543210', 'Delhi', 'Delhi', '123456789012', 'SBIN0001234']
}
const AGENCY_INSERT = `INSERT INTO public.transport_agencies
  (user_id, company_name, transport_license, pan_number, contact_name, contact_phone, city, state, bank_account, ifsc_code, status)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'pending')`

function driverPayload(userId, tag) {
  // The shape DriverRegisterPage sends through driverSupabaseApi.register.
  return [userId, `${tag} Driver`, '+919876543210', `ABCDE${++panN}F`, 'Delhi', 'eicher_14ft', '123456789012', 'SBIN0001234']
}
const DRIVER_INSERT = `INSERT INTO public.drivers
  (user_id, full_name, phone, pan_number, home_city, vehicle_type, bank_account, ifsc_code, status)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending')`

async function count(table, userId) {
  return Number((await su(`SELECT count(*)::int AS n FROM public.${table} WHERE user_id = $1`, [userId])).rows[0].n)
}

async function main() {
  await db.exec(BOOTSTRAP)
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
  for (const file of files) {
    try {
      await db.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'))
    } catch (error) {
      throw new Error(`migration ${file} failed: ${firstLine(error)}`)
    }
  }
  console.log(`migrations applied: ${files.length} (last=${files[files.length - 1]})`)

  await testCase('OP01. UI-shaped: a second agency registration by the same user is refused (23505), one row stays', async () => {
    const u = await createUser('op-agency')
    await asUser(u, AGENCY_INSERT, agencyPayload(u, 'op1'))
    const err = await sqlstateOf(() => asUser(u, AGENCY_INSERT, agencyPayload(u, 'op1b')))
    expect(err && err.code === '23505' && /agency_profile_exists/.test(err.message), `second insert: ${JSON.stringify(err)}`)
    expect((await count('transport_agencies', u)) === 1, 'expected exactly one agency row')
  })

  await testCase('OP02. UI-shaped: a second driver registration by the same user is refused (23505), one row stays', async () => {
    const u = await createUser('op-driver')
    await asUser(u, DRIVER_INSERT, driverPayload(u, 'op2'))
    const err = await sqlstateOf(() => asUser(u, DRIVER_INSERT, driverPayload(u, 'op2b')))
    expect(err && err.code === '23505' && /driver_profile_exists/.test(err.message), `second insert: ${JSON.stringify(err)}`)
    expect((await count('drivers', u)) === 1, 'expected exactly one driver row')
  })

  await testCase('OP03. two different users each register one agency and one driver profile', async () => {
    const a = await createUser('op-a')
    const b = await createUser('op-b')
    await asUser(a, AGENCY_INSERT, agencyPayload(a, 'op3a'))
    await asUser(b, AGENCY_INSERT, agencyPayload(b, 'op3b'))
    const c = await createUser('op-c')
    const d = await createUser('op-d')
    await asUser(c, DRIVER_INSERT, driverPayload(c, 'op3c'))
    await asUser(d, DRIVER_INSERT, driverPayload(d, 'op3d'))
    expect((await count('transport_agencies', a)) === 1 && (await count('transport_agencies', b)) === 1, 'agencies')
    expect((await count('drivers', c)) === 1 && (await count('drivers', d)) === 1, 'drivers')
  })

  await testCase('OP04. drivers with no user_id are not restricted; re-pointing a row to a taken user_id is refused', async () => {
    await su(DRIVER_INSERT, driverPayload(null, 'op4a'))
    await su(DRIVER_INSERT, driverPayload(null, 'op4b'))
    const taken = await createUser('op-taken')
    await su(DRIVER_INSERT, driverPayload(taken, 'op4c'))
    const err = await sqlstateOf(() =>
      su(`UPDATE public.drivers SET user_id = $1 WHERE id = (SELECT id FROM public.drivers WHERE user_id IS NULL LIMIT 1)`, [taken])
    )
    expect(err && err.code === '23505', `re-point: ${JSON.stringify(err)}`)
  })

  await testCase('OP05. on a clean database both partial unique indexes exist', async () => {
    const rows = (
      await su(`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'
                 AND indexname IN ('transport_agencies_one_per_user', 'drivers_one_per_user') ORDER BY indexname`)
    ).rows
    expect(rows.length === 2, `indexes: ${rows.map((r) => r.indexname).join(', ')}`)
    for (const r of rows) expect(/UNIQUE/.test(r.indexdef) && /WHERE \(?user_id IS NOT NULL/.test(r.indexdef), r.indexdef)
  })

  await testCase('OP06. existing duplicates are kept and editable; re-running the migration skips the index and deletes nothing', async () => {
    // Simulate hosted data from before this migration: drop the indexes, bypass the triggers, insert duplicates.
    await su('DROP INDEX public.transport_agencies_one_per_user')
    await su('DROP INDEX public.drivers_one_per_user')
    await su('ALTER TABLE public.transport_agencies DISABLE TRIGGER trg_transport_agencies_unique_owner')
    await su('ALTER TABLE public.drivers DISABLE TRIGGER trg_one_driver_per_user')
    const u = await createUser('op-dup')
    await su(AGENCY_INSERT, agencyPayload(u, 'op6a'))
    await su(AGENCY_INSERT, agencyPayload(u, 'op6b'))
    await su(DRIVER_INSERT, driverPayload(u, 'op6c'))
    await su(DRIVER_INSERT, driverPayload(u, 'op6d'))
    await su('ALTER TABLE public.transport_agencies ENABLE TRIGGER trg_transport_agencies_unique_owner')
    await su('ALTER TABLE public.drivers ENABLE TRIGGER trg_one_driver_per_user')
    const before = Number((await su('SELECT (SELECT count(*) FROM public.transport_agencies) + (SELECT count(*) FROM public.drivers) AS n')).rows[0].n)

    await actAsService()
    await db.exec(readFileSync(join(MIGRATIONS_DIR, MIGRATION), 'utf8'))

    const after = Number((await su('SELECT (SELECT count(*) FROM public.transport_agencies) + (SELECT count(*) FROM public.drivers) AS n')).rows[0].n)
    expect(after === before, `row count changed ${before} -> ${after}`)
    const idx = (await su(`SELECT count(*)::int AS n FROM pg_indexes WHERE schemaname = 'public'
                            AND indexname IN ('transport_agencies_one_per_user', 'drivers_one_per_user')`)).rows[0].n
    expect(Number(idx) === 0, `unique index created over duplicates (${idx})`)
    // The duplicates can still be edited (user_id unchanged), but a third row is still refused.
    await su(`UPDATE public.transport_agencies SET company_name = company_name || ' (edited)' WHERE user_id = $1`, [u])
    await su(`UPDATE public.drivers SET home_city = 'Noida' WHERE user_id = $1`, [u])
    const err = await sqlstateOf(() => su(AGENCY_INSERT, agencyPayload(u, 'op6e')))
    expect(err && err.code === '23505', `third insert: ${JSON.stringify(err)}`)
    expect((await count('transport_agencies', u)) === 2 && (await count('drivers', u)) === 2, 'duplicates kept')
  })

  await testCase('OP08. a non-admin writing a row for another account gets the RLS refusal, never driver_profile_exists', async () => {
    const owner = await createUser('op-victim')
    await su(DRIVER_INSERT, driverPayload(owner, 'op8a'))
    const attacker = await createUser('op-attacker')
    const err = await sqlstateOf(() => asUser(attacker, DRIVER_INSERT, driverPayload(owner, 'op8b')))
    expect(err && err.code === '42501' && !/profile_exists/.test(err.message), `cross-account insert: ${JSON.stringify(err)}`)
    expect((await count('drivers', owner)) === 1, 'row count changed')
  })

  await testCase('OP09. an admin cannot add a second driver row for an account that already has one', async () => {
    const admin = await createUser('op-admin')
    await su(`UPDATE public.users SET role = 'admin' WHERE id = $1`, [admin])
    const owner = await createUser('op-owner9')
    await su(DRIVER_INSERT, driverPayload(owner, 'op9a'))
    const err = await sqlstateOf(() => asUser(admin, DRIVER_INSERT, driverPayload(owner, 'op9b')))
    expect(err && err.code === '23505', `admin second row: ${JSON.stringify(err)}`)
  })

  // A SECURITY DEFINER function runs its INSERT as the function owner, so RLS no longer refuses a row for
  // another account. The caller check may skip only direct API writes (current_user anon/authenticated).
  async function definerInsert(name, insertSql, cols) {
    await su(`CREATE OR REPLACE FUNCTION public.${name}(${cols.map((c, i) => `p${i} ${c}`).join(', ')})
      RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
      BEGIN ${insertSql.replace(/\$(\d+)/g, (_, n) => `p${Number(n) - 1}`)}; END $f$`)
    await su(`GRANT EXECUTE ON FUNCTION public.${name}(${cols.join(', ')}) TO authenticated`)
  }

  await testCase('OP10. a non-admin cannot add a second driver row for another account through a SECURITY DEFINER caller', async () => {
    await definerInsert('op10_definer_driver_insert', DRIVER_INSERT, ['uuid', 'text', 'text', 'text', 'text', 'text', 'text', 'text'])
    const owner = await createUser('op-owner10')
    await su(DRIVER_INSERT, driverPayload(owner, 'op10a'))
    const caller = await createUser('op-caller10')
    const p = driverPayload(owner, 'op10b')
    const err = await sqlstateOf(() =>
      asUser(caller, `SELECT public.op10_definer_driver_insert($1, $2, $3, $4, $5, $6, $7, $8)`, p)
    )
    expect(err && err.code === '23505' && /driver_profile_exists/.test(err.message), `definer insert: ${JSON.stringify(err)}`)
    expect((await count('drivers', owner)) === 1, 'second driver row was added')
  })

  await testCase('OP11. a non-admin cannot add a second agency row for another account through a SECURITY DEFINER caller', async () => {
    await definerInsert('op11_definer_agency_insert', AGENCY_INSERT, ['uuid', 'text', 'text', 'text', 'text', 'text', 'text', 'text', 'text', 'text'])
    const owner = await createUser('op-owner11')
    await su(AGENCY_INSERT, agencyPayload(owner, 'op11a'))
    const caller = await createUser('op-caller11')
    const p = agencyPayload(owner, 'op11b')
    const err = await sqlstateOf(() =>
      asUser(caller, `SELECT public.op11_definer_agency_insert($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`, p)
    )
    expect(err && err.code === '23505' && /agency_profile_exists/.test(err.message), `definer insert: ${JSON.stringify(err)}`)
    expect((await count('transport_agencies', owner)) === 1, 'second agency row was added')
  })

  await testCase('OP12. a suspended agency owner registering again is still refused (23505)', async () => {
    const u = await createUser('op-susp')
    await su(AGENCY_INSERT, agencyPayload(u, 'op12a'))
    await su(`UPDATE public.transport_agencies SET status = 'suspended' WHERE user_id = $1`, [u])
    const err = await sqlstateOf(() => asUser(u, AGENCY_INSERT, agencyPayload(u, 'op12b')))
    expect(err && err.code === '23505' && /agency_profile_exists/.test(err.message), `second insert: ${JSON.stringify(err)}`)
    expect((await count('transport_agencies', u)) === 1, 'expected exactly one agency row')
  })

  await testCase('OP07. guard functions: SECURITY INVOKER, pinned search_path, no EXECUTE for anon or authenticated', async () => {
    const rows = (
      await su(`SELECT p.proname, p.prosecdef, p.proconfig,
                       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
                       has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec
                  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                 WHERE n.nspname = 'public' AND p.proname IN ('guard_one_agency_per_user', 'guard_one_driver_per_user')`)
    ).rows
    expect(rows.length === 2, `functions: ${rows.length}`)
    for (const f of rows) {
      expect(f.prosecdef === false, `${f.proname} is SECURITY DEFINER: current_user would not be the caller`)
      expect(/search_path=public/.test(JSON.stringify(f.proconfig)), `${f.proname} proconfig ${JSON.stringify(f.proconfig)}`)
      expect(f.auth_exec === false && f.anon_exec === false, `${f.proname} auth=${f.auth_exec} anon=${f.anon_exec}`)
    }
  })

  const failed = results.filter((r) => !r.pass)
  console.log(`\n${results.length - failed.length}/${results.length} cases passed`)
  if (failed.length) {
    console.log('FAILED:', failed.map((f) => f.name).join('; '))
    process.exit(1)
  }
}

main().catch((error) => {
  console.error('FAIL:', firstLine(error))
  process.exit(1)
})
