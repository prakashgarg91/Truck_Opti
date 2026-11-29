#!/usr/bin/env node
/**
 * Logical database backup: every readable table to newline-delimited JSON (gzip) plus a
 * manifest with row counts, sha256 hashes and the applied migration versions.
 * Pure Node + the pg package over the existing connection string: no Docker, no pg_dump
 * binary (neither is installed on this machine).
 *
 * Usage:
 *   BACKUP_DB_URL=<connection string> node scripts/prod/backup_db.mjs --out <dir>
 *   node --env-file=.env.backup scripts/prod/backup_db.mjs --out "G:\My Drive\TruckOptiBackups"
 *
 * What it does:
 *   - reads the connection string from env BACKUP_DB_URL (never printed, never logged)
 *   - exports every user table of schema public, plus auth.users, auth.identities,
 *     storage.buckets and storage.objects (metadata rows) when the connecting role can read
 *     them; unreadable ones are recorded in the manifest as skipped
 *   - writes <out>/<timestamp>/<schema>.<table>.ndjson.gz (one JSON object per line),
 *     streamed through a server-side cursor of 1000 rows inside ONE repeatable-read
 *     transaction, so all tables come from the same snapshot
 *   - writes manifest.json: table list, row counts, per-file sha256, column types and the
 *     migration versions from supabase_migrations.schema_migrations
 *   - refuses to write inside the repository folder (point --out at a Google Drive synced
 *     folder or another safe place)
 *   - exit code 1 on any error
 *
 * The pg package is resolved the same way scripts/race/_realPg.mjs resolves it: from the
 * repository's own node_modules when installed there, otherwise from RACE_MODULES
 * (default D:/tmp/pgrace).
 *
 * Schema is NOT part of the backup: a restore expects the target to be created first with
 * `supabase db push` (see docs/BACKUP-AND-RESTORE.md).
 */
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createGzip } from 'node:zlib'

const here = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(here, '..', '..')

function loadPg() {
  const MODULES = process.env.RACE_MODULES ?? 'D:/tmp/pgrace'
  for (const base of [join(REPO_ROOT, 'package.json'), join(MODULES, 'package.json')]) {
    try {
      return createRequire(base)('pg')
    } catch {
      /* pg is not installed there; try the next location */
    }
  }
  console.error(`FAIL: the pg package is not installed. Run  npm i pg  inside the repository, or install it in ${MODULES} (npm i pg) and keep RACE_MODULES pointing there.`)
  process.exit(1)
}
const pg = loadPg()

// Full-fidelity round trip: keep the server text for date/time and wide numeric types.
// JS Date/Number parsing would lose microseconds and integers above 2^53.
// (date, time, timestamp, timestamptz, interval, timetz, numeric, int8)
for (const oid of [1082, 1083, 1114, 1184, 1186, 1266, 1700, 20]) pg.types.setTypeParser(oid, (v) => v)

const args = process.argv.slice(2)
const opt = (n) => {
  const i = args.indexOf(`--${n}`)
  return i >= 0 && i + 1 < args.length ? args[i + 1] : null
}
const qi = (s) => `"${String(s).replace(/"/g, '""')}"`
const ident = (schema, table) => `${qi(schema)}.${qi(table)}`
const firstLine = (e) => String(e?.message ?? e).split('\n')[0]
const p2 = (n) => String(n).padStart(2, '0')
const stamp = (d = new Date()) => `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`

const DB_URL = process.env.BACKUP_DB_URL
const OPTIONAL_TABLES = [
  ['auth', 'users'],
  ['auth', 'identities'],
  ['storage', 'buckets'],
  ['storage', 'objects'],
]

function usage() {
  console.log(`backup_db.mjs - logical backup of every readable table to ndjson.gz + manifest.json (no Docker, no pg_dump)

usage: node --env-file=.env.backup scripts/prod/backup_db.mjs --out <dir>

  --out <dir>     destination folder, OUTSIDE the repository (e.g. a Google Drive synced folder)
  BACKUP_DB_URL   env: the database connection string (never printed)

Each run creates <dir>/<timestamp>/ holding one <schema>.<table>.ndjson.gz per table plus
manifest.json (row counts, sha256 per file, migration versions).
Schema is NOT backed up; a restore target must be created by \`supabase db push\` first.`)
}

/**
 * One table -> one ndjson.gz. Rows stream from a server-side cursor (FETCH 1000 at a time)
 * through gzip to disk; the sha256 of the gzip bytes is computed on the fly.
 * bytea values are written as {"__bytea__": "<hex>"} so restore_db.mjs can rebuild them.
 */
async function exportTable(client, schema, table, dir, idx) {
  const file = `${schema}.${table}.ndjson.gz`
  const columns = (await client.query(
    `SELECT a.attname AS name, a.atttypid::int AS oid
       FROM pg_attribute a
      WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
      ORDER BY a.attnum`,
    [`${schema}.${table}`]
  )).rows
  const cur = qi(`bk_${idx}`)
  const out = createWriteStream(join(dir, file))
  const gz = createGzip()
  const hash = createHash('sha256')
  gz.pipe(out)
  gz.pipe(hash)
  let rows = 0
  await client.query(`DECLARE ${cur} CURSOR FOR SELECT * FROM ${ident(schema, table)}`)
  try {
    for (;;) {
      const fetched = await client.query(`FETCH FORWARD 1000 FROM ${cur}`)
      if (!fetched.rows.length) break
      for (const row of fetched.rows) {
        const plain = Object.fromEntries(
          Object.entries(row).map(([k, v]) => [k, Buffer.isBuffer(v) ? { __bytea__: v.toString('hex') } : v])
        )
        if (!gz.write(`${JSON.stringify(plain)}\n`)) await once(gz, 'drain')
        rows++
      }
    }
  } finally {
    await client.query(`CLOSE ${cur}`).catch(() => {})
  }
  await new Promise((res, rej) => {
    out.on('error', rej)
    out.on('finish', res)
    gz.end()
  })
  return { schema, table, file, rows, sha256: hash.digest('hex'), bytes: out.bytesWritten, columns }
}

async function main() {
  if (args.includes('--help') || args.includes('-h')) {
    usage()
    return 0
  }
  const outArg = opt('out')
  if (!outArg) {
    console.error('FAIL: --out <dir> is required (a Google Drive synced folder or another safe place outside the repository).')
    return 1
  }
  if (!DB_URL) {
    console.error('FAIL: env BACKUP_DB_URL is not set. Put the connection string in a git-ignored .env.backup file and run: node --env-file=.env.backup scripts/prod/backup_db.mjs --out <dir>  (see docs/BACKUP-AND-RESTORE.md)')
    return 1
  }
  const redact = (s) => String(s).split(DB_URL).join('<redacted connection string>')
  const outRoot = resolve(outArg)
  if (outRoot.toLowerCase() === REPO_ROOT.toLowerCase() || outRoot.toLowerCase().startsWith(REPO_ROOT.toLowerCase() + sep)) {
    console.error(`FAIL: --out ${outArg} is inside the repository. Backups must live outside it: point --out at a Google Drive synced folder (for example "G:\\My Drive\\TruckOptiBackups") or another safe place.`)
    return 1
  }
  mkdirSync(outRoot, { recursive: true })
  let dir = join(outRoot, stamp())
  for (let n = 2; existsSync(dir); n++) dir = join(outRoot, `${stamp()}-${n}`)
  mkdirSync(dir, { recursive: true })

  const client = new pg.Client({ connectionString: DB_URL, application_name: 'truckopti-backup' })
  try {
    await client.connect()
    const version = (await client.query('SHOW server_version')).rows[0].server_version

    // Probe the optional cross-schema tables and the migration list BEFORE the snapshot
    // transaction: a permission error must fail only its own statement, not abort the tx.
    const optional = []
    const skipped = []
    for (const [schema, table] of OPTIONAL_TABLES) {
      const key = `${schema}.${table}`
      const exists = (await client.query('SELECT to_regclass($1) IS NOT NULL AS ok', [key])).rows[0].ok
      if (!exists) {
        skipped.push({ table: key, reason: 'does not exist' })
        continue
      }
      try {
        await client.query(`SELECT * FROM ${ident(schema, table)} LIMIT 1`)
        optional.push([schema, table])
      } catch (e) {
        skipped.push({ table: key, reason: `not readable: ${firstLine(e)}` })
      }
    }
    let migrations = null
    let migrationNote = 'not read'
    try {
      migrations = (await client.query('SELECT version FROM supabase_migrations.schema_migrations ORDER BY version')).rows.map((x) => x.version)
    } catch (e) {
      migrationNote = `supabase_migrations.schema_migrations not readable: ${firstLine(e)}`
    }

    const tables = []
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ')
    try {
      await client.query(`SET LOCAL datestyle TO 'ISO, MDY'`)
      await client.query(`SET LOCAL timezone TO 'UTC'`)
      const publicTables = (await client.query(
        `SELECT c.relname AS t
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
          ORDER BY c.relname`
      )).rows.map((x) => ['public', x.t])
      let i = 0
      for (const [schema, table] of [...publicTables, ...optional]) {
        const entry = await exportTable(client, schema, table, dir, i++)
        tables.push(entry)
        console.log(`  ${schema}.${table}: ${entry.rows} rows -> ${entry.file}`)
      }
      await client.query('COMMIT')
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {})
      throw e
    }

    const manifest = {
      tool: 'truckopti-backup/1',
      created: new Date().toISOString(),
      postgres_version: version,
      snapshot: 'one repeatable-read transaction for all tables (datestyle ISO, timezone UTC)',
      tables,
      skipped,
      migrations: { versions: migrations, note: migrations ? null : migrationNote },
      rows_total: tables.reduce((n, t) => n + t.rows, 0),
    }
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2))
    console.log(`\nbackup ok: ${tables.length} tables, ${manifest.rows_total} rows -> ${dir}`)
    if (skipped.length) console.log(`skipped (not readable): ${skipped.map((s) => s.table).join(', ')}`)
    console.log(`migrations: ${migrations ? `${migrations.length} versions (${migrations[0]}..${migrations[migrations.length - 1]})` : migrationNote}`)
    return 0
  } catch (e) {
    console.error(`FAIL: ${redact(e.code ? `${e.code}: ` : '')}${redact(firstLine(e))}`)
    return 1
  } finally {
    await client.end().catch(() => {})
  }
}

main()
  .then((code) => process.exit(code ?? 0))
  .catch((e) => {
    console.error(`FAIL: ${String(e?.message ?? e).split('\n')[0]}`)
    process.exit(1)
  })
