#!/usr/bin/env node
/**
 * Realtime leak fix: SQL-level proof on PGlite.
 *
 * Replays supabase/migrations in filename order. Just before the last migration
 * (20261206040000_realtime_locked_tables.sql) it checks that agency_driver_employment is still in the
 * supabase_realtime publication (the state the fix exists to change). It then applies that migration
 * and checks that no column-locked table remains published, that the other realtime tables are kept,
 * and that re-running the migration is a no-op.
 *
 * Locked-column tables (must not be published): agency_driver_employment (20261205020000),
 * drivers, transport_agencies, customers (20261204040000).
 *
 * Not covered: the Supabase Realtime server itself and whether its broadcast honours column grants.
 * This is local DB evidence only. It never touches a live project.
 *
 * Usage:  node scripts/realtime_locked_tables.db.test.mjs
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
const THIS_MIGRATION = '20261206040000_realtime_locked_tables.sql'

const LOCKED_TABLES = ['agency_driver_employment', 'drivers', 'transport_agencies', 'customers']
const KEPT_TABLES = ['shipments', 'trucks', 'notifications', 'job_offers', 'driver_locations', 'agency_jobs']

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

async function applyFile(file) {
  try {
    await db.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'))
  } catch (error) {
    const message = error && error.message ? error.message.split('\n')[0] : String(error)
    throw new Error(`migration ${file} failed: ${message}`)
  }
}

/** Public tables currently in the supabase_realtime publication, as a sorted list. */
async function publishedTables() {
  const r = await db.query(
    `SELECT tablename FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public'
      ORDER BY tablename`
  )
  return r.rows.map((row) => row.tablename)
}

async function main() {
  await db.exec(BOOTSTRAP)
  // Test setup: create the publication if the bootstrap did not (idempotent).
  await db.exec(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
        CREATE PUBLICATION supabase_realtime;
      END IF;
    END $$;
  `)

  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
  expect(files.includes(THIS_MIGRATION), `${THIS_MIGRATION} is missing from the migrations folder`)

  // Replay every migration that sorts before the fix.
  for (const file of files) {
    if (file === THIS_MIGRATION) break
    await applyFile(file)
  }

  const before = await publishedTables()
  record(
    'R0. before the fix, agency_driver_employment is still published (the leak exists)',
    before.includes('agency_driver_employment'),
    `published: ${before.join(', ')}`
  )

  await applyFile(THIS_MIGRATION)

  const after = await publishedTables()
  const leaked = LOCKED_TABLES.filter((t) => after.includes(t))
  record(
    'R1. after the fix, no column-locked table is in supabase_realtime',
    leaked.length === 0,
    leaked.length ? `still published: ${leaked.join(', ')}` : `published: ${after.join(', ')}`
  )

  const keptMissing = KEPT_TABLES.filter((t) => before.includes(t) && !after.includes(t))
  record(
    'R2. realtime tables without locked columns are kept published',
    keptMissing.length === 0,
    keptMissing.length ? `dropped by mistake: ${keptMissing.join(', ')}` : `kept: ${KEPT_TABLES.filter((t) => after.includes(t)).join(', ')}`
  )

  let rerunOk = true
  let rerunError = ''
  try {
    await applyFile(THIS_MIGRATION)
  } catch (error) {
    rerunOk = false
    rerunError = error.message
  }
  const afterRerun = await publishedTables()
  record(
    'R3. re-running the fix is a no-op (idempotent, no error)',
    rerunOk && JSON.stringify(afterRerun) === JSON.stringify(after),
    rerunOk ? 'publication unchanged' : rerunError
  )

  // The app still writes and reads the rest of the chain: the fix must not break the replayed schema.
  const hasTable = await db.query(
    `SELECT count(*)::int AS n FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = 'agency_driver_employment'`
  )
  record(
    'R4. the locked table itself still exists (only its publication membership changed)',
    Number(hasTable.rows[0].n) === 1
  )

  const failed = results.filter((r) => !r.pass).length
  console.log(`\n${results.length - failed}/${results.length} cases passed`)
  if (failed > 0) process.exit(1)
}

main().catch((error) => {
  console.error('FAIL:', error && error.message ? error.message : error)
  process.exit(1)
})
