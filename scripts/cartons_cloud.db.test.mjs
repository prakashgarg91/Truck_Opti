#!/usr/bin/env node
/**
 * BOOK-13: carton types are saved to the cloud per user — PGlite battery.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the full
 * supabase/migrations chain and reads/writes public.cartons the way PostgREST does:
 * `SET ROLE authenticated` (or anon) with `request.jwt.claims`.
 *
 * Contract under test:
 *   - A signed-in user saves their own carton types (created_by = them) and reads them back
 *     together with the built-in reference cartons (created_by IS NULL).
 *   - Another user and anon never see a user's cartons; everyone keeps reading the reference cartons.
 *   - Only the owner edits or deletes a carton; nobody edits or deletes a reference carton.
 *   - Nobody saves a carton as someone else or hands theirs over; anon cannot write at all.
 *   - Sizes and weight must be above zero.
 *
 * Evidence class: local DB only (PGlite, single session). No hosted PostgREST behaviour.
 *
 * Usage:  node scripts/cartons_cloud.db.test.mjs   (from the repo root)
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

async function asAnon(sql, params = []) {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', '{}', false)`)
  await db.exec('SET ROLE anon')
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


const cartonNames = async (userId) =>
  (await asUser(userId, `SELECT name FROM public.cartons ORDER BY name`)).rows.map((r) => r.name)
const addCarton = (userId, name, weight = 8.5) =>
  asUser(
    userId,
    `INSERT INTO public.cartons (name, length, width, height, weight, fragile, stackable)
     VALUES ($1, 40, 30, 30, $2, false, true) RETURNING id, created_by`,
    [name, weight]
  )

// A hosted DB may still carry the open policies from 20260212000000_production_setup.sql (or
// others added by hand). They are created here right before the cartons migration runs, so the
// battery proves that migration removes every older policy on public.cartons.
const CARTONS_MIGRATION = '20261212010000_cartons_owner_rows.sql'
const STALE_OPEN_POLICIES = `
  DROP POLICY IF EXISTS "Public read access for cartons" ON public.cartons;
  CREATE POLICY "Public read access for cartons" ON public.cartons FOR SELECT USING (true);
  DROP POLICY IF EXISTS "Authenticated users can insert cartons" ON public.cartons;
  CREATE POLICY "Authenticated users can insert cartons" ON public.cartons FOR INSERT TO authenticated WITH CHECK (true);
  DROP POLICY IF EXISTS "Authenticated users can update cartons" ON public.cartons;
  CREATE POLICY "Authenticated users can update cartons" ON public.cartons FOR UPDATE TO authenticated USING (true);
  DROP POLICY IF EXISTS "Authenticated users can delete cartons" ON public.cartons;
  CREATE POLICY "Authenticated users can delete cartons" ON public.cartons FOR DELETE TO authenticated USING (true);
  CREATE POLICY "hand made open cartons policy" ON public.cartons FOR ALL TO authenticated USING (true) WITH CHECK (true);
`
const EXPECTED_POLICIES = ['cartons_delete_own', 'cartons_insert_own', 'cartons_read_reference_or_own', 'cartons_update_own']

async function main() {
  await db.exec(BOOTSTRAP)
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
  for (const file of files) {
    if (file === CARTONS_MIGRATION) await db.exec(STALE_OPEN_POLICIES)
    try {
      await db.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'))
    } catch (error) {
      throw new Error(`migration ${file} failed: ${firstLine(error)}`)
    }
  }
  console.log(`migrations applied: ${files.length} (last=${files[files.length - 1]})`)

  const customer = await createUser('customer')
  const stranger = await createUser('stranger')
  const referenceCount = (await su(`SELECT count(*)::int AS n FROM public.cartons`)).rows[0].n

  await testCase('C1. a user saves a carton type; it is theirs and they read it back with the reference cartons', async () => {
    const before = await cartonNames(customer)
    expect(before.length === referenceCount, `reference cartons not readable: ${before.length}/${referenceCount}`)
    const r = (await addCarton(customer, 'C1 Shoe box')).rows[0]
    expect(r.created_by === customer, `created_by=${r.created_by}`)
    const after = await cartonNames(customer)
    expect(after.includes('C1 Shoe box'), 'own carton not listed')
    expect(after.length === before.length + 1, 'reference cartons lost')
  })

  await testCase('C2. another user and anon do not see it; they still see the reference cartons', async () => {
    await addCarton(customer, 'C2 Private box')
    const theirs = await cartonNames(stranger)
    expect(!theirs.includes('C2 Private box'), 'stranger sees it')
    expect(theirs.length === referenceCount, `stranger sees ${theirs.length} rows, want ${referenceCount}`)
    const anon = (await asAnon(`SELECT name, created_by FROM public.cartons`)).rows
    expect(!anon.some((r) => r.name === 'C2 Private box'), 'anon sees it')
    expect(anon.length === referenceCount && anon.every((r) => r.created_by === null), 'anon lost the reference cartons')
  })

  await testCase('C3. the owner edits and deletes it; another user cannot', async () => {
    const id = (await addCarton(customer, 'C3 Box')).rows[0].id
    const hijack = await asUser(stranger, `UPDATE public.cartons SET name = 'hacked' WHERE id = $1 RETURNING id`, [id])
    expect(hijack.rows.length === 0, 'stranger updated it')
    const gone = await asUser(stranger, `DELETE FROM public.cartons WHERE id = $1 RETURNING id`, [id])
    expect(gone.rows.length === 0, 'stranger deleted it')
    const upd = await asUser(customer, `UPDATE public.cartons SET weight = 9 WHERE id = $1 RETURNING weight`, [id])
    expect(Number(upd.rows[0]?.weight) === 9, 'owner could not update')
    const del = await asUser(customer, `DELETE FROM public.cartons WHERE id = $1 RETURNING id`, [id])
    expect(del.rows.length === 1, 'owner could not delete')
  })

  await testCase('C4. nobody can save a carton as someone else, hand theirs over, or edit the reference cartons', async () => {
    await expectRaises(
      asUser(
        customer,
        `INSERT INTO public.cartons (name, length, width, height, weight, created_by) VALUES ('C4 forged', 1, 1, 1, 1, $1)`,
        [stranger]
      ),
      'row-level security'
    )
    await expectRaises(
      asUser(customer, `INSERT INTO public.cartons (name, length, width, height, weight, created_by) VALUES ('C4 ref', 1, 1, 1, 1, NULL)`),
      'row-level security'
    )
    const id = (await addCarton(customer, 'C4 Box')).rows[0].id
    await expectRaises(asUser(customer, `UPDATE public.cartons SET created_by = $2 WHERE id = $1`, [id, stranger]), 'row-level security')
    await expectRaises(asUser(customer, `UPDATE public.cartons SET created_by = NULL WHERE id = $1`, [id]), 'row-level security')
    const ref = await asUser(customer, `UPDATE public.cartons SET name = 'mine now' WHERE created_by IS NULL RETURNING id`)
    expect(ref.rows.length === 0, 'reference carton edited')
    const refDel = await asUser(customer, `DELETE FROM public.cartons WHERE created_by IS NULL RETURNING id`)
    expect(refDel.rows.length === 0, 'reference carton deleted')
    await expectRaises(asAnon(`INSERT INTO public.cartons (name, length, width, height, weight) VALUES ('anon', 1, 1, 1, 1)`), '')
    const anonDel = await asAnon(`DELETE FROM public.cartons RETURNING id`).then((r) => r.rows.length, () => 0)
    expect(anonDel === 0, 'anon deleted cartons')
    const n = (await su(`SELECT count(*)::int AS n FROM public.cartons WHERE created_by IS NULL`)).rows[0].n
    expect(n === referenceCount, `reference cartons changed: ${n}`)
  })

  await testCase('C5. sizes and weight must be above zero and the name must not be blank', async () => {
    await expectRaises(addCarton(customer, 'C5 Zero', 0), 'cartons_positive_size_check')
    await expectRaises(
      asUser(customer, `INSERT INTO public.cartons (name, length, width, height, weight) VALUES ('C5 Neg', -1, 1, 1, 1)`),
      'cartons_positive_size_check'
    )
    await expectRaises(addCarton(customer, '   '), 'cartons_name_check')
  })

  await testCase('C6. older open policies on cartons are gone: only the owner policies remain', async () => {
    const names = (
      await su(`SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'cartons' ORDER BY policyname`)
    ).rows.map((r) => r.policyname)
    expect(JSON.stringify(names) === JSON.stringify(EXPECTED_POLICIES), `policies: ${names.join(', ')}`)
    const id = (await addCarton(customer, 'C6 Box')).rows[0].id
    const seen = await asUser(stranger, `SELECT id FROM public.cartons WHERE id = $1`, [id])
    expect(seen.rows.length === 0, 'stranger reads it')
    const upd = await asUser(stranger, `UPDATE public.cartons SET name = 'hacked' WHERE id = $1 RETURNING id`, [id])
    expect(upd.rows.length === 0, 'stranger updated it')
    const del = await asUser(stranger, `DELETE FROM public.cartons WHERE id = $1 RETURNING id`, [id])
    expect(del.rows.length === 0, 'stranger deleted it')
    await expectRaises(
      asUser(stranger, `INSERT INTO public.cartons (name, length, width, height, weight, created_by) VALUES ('C6 forged', 1, 1, 1, 1, $1)`, [
        customer,
      ]),
      'row-level security'
    )
  })

  const failed = results.filter((r) => !r.pass)
  console.log(`\n${results.length - failed.length}/${results.length} cases passed`)
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('FATAL', error)
  process.exit(1)
})
