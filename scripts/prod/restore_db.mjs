#!/usr/bin/env node
/**
 * Logical database restore for backups made by scripts/prod/backup_db.mjs.
 * Pure Node + the pg package: no Docker, no pg_restore binary.
 *
 * Usage:
 *   node --env-file=.env.backup scripts/prod/restore_db.mjs --from <backup timestamp dir> --target-url-env RESTORE_DB_URL
 *
 * Steps:
 *   1. verifies the sha256 of every file listed in manifest.json: a tampered or truncated
 *      backup is refused before the target is touched
 *   2. refuses to run if the target already has rows in any listed table, unless
 *      --force-empty-check-off is passed
 *   3. loads every table in foreign-key dependency order, one transaction per table, with
 *      SET session_replication_role = replica inside the transaction (its transaction-local
 *      form, SET LOCAL; servers that deny it are warned once and loaded in dependency order
 *      alone)
 *   4. compares the row count of every table against the manifest and prints PASS/FAIL
 *
 * Schema is NOT restored: the target must first be created by `supabase db push`
 * (migrations), then the data is restored here. See docs/BACKUP-AND-RESTORE.md.
 * The connection string is read from the env var named by --target-url-env (default
 * RESTORE_DB_URL) and is never printed.
 */
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'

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

const args = process.argv.slice(2)
const opt = (n) => {
  const i = args.indexOf(`--${n}`)
  return i >= 0 && i + 1 < args.length ? args[i + 1] : null
}
const qi = (s) => `"${String(s).replace(/"/g, '""')}"`
const ident = (schema, table) => `${qi(schema)}.${qi(table)}`
const firstLine = (e) => String(e?.message ?? e).split('\n')[0]

const FROM = opt('from')
const TARGET_ENV = opt('target-url-env') ?? 'RESTORE_DB_URL'
const FORCE = args.includes('--force-empty-check-off')
const DB_URL = process.env[TARGET_ENV]

const JSON_OIDS = new Set([114, 3802]) // json, jsonb
const BYTEA_OID = 17

function usage() {
  console.log(`restore_db.mjs - restore a backup made by backup_db.mjs into a target database

usage: node --env-file=.env.backup scripts/prod/restore_db.mjs --from <dir> [--target-url-env RESTORE_DB_URL] [--force-empty-check-off]

  --from <dir>                  the timestamped backup folder that contains manifest.json
  --target-url-env <NAME>       env var holding the target connection string (default RESTORE_DB_URL)
  --force-empty-check-off       allow restoring into a target that already has rows

The target schema must exist first: run \`supabase db push\` (migrations) before restoring data.`)
}

async function sha256File(file) {
  const hash = createHash('sha256')
  await pipeline(createReadStream(file), hash)
  return hash.digest('hex')
}

/** Decompressed NDJSON lines of one backup file, as strings (utf-8 boundaries respected). */
async function* ndjsonLines(file) {
  const stream = createReadStream(file).pipe(createGunzip())
  stream.setEncoding('utf8')
  let buf = ''
  for await (const chunk of stream) {
    buf += chunk
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i)
      buf = buf.slice(i + 1)
      if (line.trim()) yield line
    }
  }
  if (buf.trim()) yield buf
}

/** NDJSON value -> pg parameter, using the column type recorded in the manifest. */
function toParam(value, oid) {
  if (value === null || value === undefined) return null
  if (oid === BYTEA_OID && typeof value === 'object' && typeof value.__bytea__ === 'string') return Buffer.from(value.__bytea__, 'hex')
  if (JSON_OIDS.has(oid)) return JSON.stringify(value)
  return value
}

async function countRows(client, t) {
  return (await client.query(`SELECT count(*)::int AS n FROM ${ident(t.schema, t.table)}`)).rows[0].n
}

/** Foreign-key edges of the TARGET, as [child, parent] schema.table pairs. */
async function fkEdges(client) {
  const rows = (await client.query(
    `SELECT ns.nspname AS cs, cl.relname AS ct, ns2.nspname AS ps, cl2.relname AS pt
       FROM pg_constraint con
       JOIN pg_class cl ON cl.oid = con.conrelid JOIN pg_namespace ns ON ns.oid = cl.relnamespace
       JOIN pg_class cl2 ON cl2.oid = con.confrelid JOIN pg_namespace ns2 ON ns2.oid = cl2.relnamespace
      WHERE con.contype = 'f'`
  )).rows
  return rows.map((r) => [`${r.cs}.${r.ct}`, `${r.ps}.${r.pt}`])
}

/** Parents first (tables whose dependencies are all loaded); cycles fall back to manifest order. */
function topoOrder(tables, edges) {
  const names = tables.map((t) => `${t.schema}.${t.table}`)
  const inBackup = new Set(names)
  const deps = new Map(names.map((n) => [n, new Set()]))
  for (const [child, parent] of edges) {
    if (child !== parent && inBackup.has(child) && inBackup.has(parent)) deps.get(child).add(parent)
  }
  const done = new Set()
  const out = []
  for (let progress = true; out.length < names.length && progress;) {
    progress = false
    for (const n of names) {
      if (done.has(n)) continue
      if ([...deps.get(n)].every((d) => done.has(d))) {
        out.push(n)
        done.add(n)
        progress = true
      }
    }
  }
  for (const n of names) if (!done.has(n)) out.push(n) // dependency cycles: replica mode covers them
  return out
}

async function insertBatch(client, t, cols, batch) {
  const ncols = cols.length
  const values = []
  const tuples = batch.map((row, r) => {
    const ph = []
    for (let c = 0; c < ncols; c++) {
      ph.push(`$${r * ncols + c + 1}`)
      values.push(toParam(row[cols[c].name], cols[c].oid))
    }
    return `(${ph.join(',')})`
  })
  await client.query(
    `INSERT INTO ${ident(t.schema, t.table)} (${cols.map((c) => qi(c.name)).join(',')}) VALUES ${tuples.join(',')}`,
    values
  )
}

/** One table, one transaction, streamed from the ndjson.gz in batches. */
async function loadTable(client, t, fromDir, replica) {
  const cols = t.columns
  const rowsPerBatch = Math.max(1, Math.min(500, Math.floor(60000 / cols.length)))
  let loaded = 0
  await client.query('BEGIN')
  try {
    if (replica) await client.query('SET LOCAL session_replication_role = replica')
    let batch = []
    for await (const line of ndjsonLines(join(fromDir, t.file))) {
      batch.push(JSON.parse(line))
      if (batch.length >= rowsPerBatch) {
        await insertBatch(client, t, cols, batch)
        loaded += batch.length
        batch = []
      }
    }
    if (batch.length) {
      await insertBatch(client, t, cols, batch)
      loaded += batch.length
    }
    await client.query('COMMIT')
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {})
    throw new Error(`${t.schema}.${t.table}: ${e.code ? `${e.code}: ` : ''}${firstLine(e)}`)
  }
  return loaded
}

async function main() {
  if (args.includes('--help') || args.includes('-h')) {
    usage()
    return 0
  }
  if (!FROM) {
    console.error('FAIL: --from <dir> is required: the timestamped backup folder that contains manifest.json.')
    return 1
  }
  const fromDir = resolve(FROM)
  const manifestPath = join(fromDir, 'manifest.json')
  if (!existsSync(manifestPath)) {
    console.error(`FAIL: ${manifestPath} not found. Point --from at the timestamped folder created by backup_db.mjs (it contains manifest.json).`)
    return 1
  }
  let manifest
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch (e) {
    console.error(`FAIL: manifest.json is not valid JSON: ${firstLine(e)}`)
    return 1
  }
  if (!Array.isArray(manifest.tables) || !manifest.tables.length) {
    console.error('FAIL: manifest.json lists no tables.')
    return 1
  }
  for (const t of manifest.tables) {
    if (!Array.isArray(t.columns) || !t.columns.length || typeof t.file !== 'string' || typeof t.sha256 !== 'string') {
      console.error(`FAIL: manifest entry for ${t.schema}.${t.table} is malformed (columns/file/sha256 missing).`)
      return 1
    }
  }

  // 1. verify every file hash before touching the target
  let bad = 0
  for (const t of manifest.tables) {
    const file = join(fromDir, t.file)
    if (!existsSync(file)) {
      console.error(`FAIL: ${t.file}: listed in the manifest but missing on disk`)
      bad++
      continue
    }
    const sha = await sha256File(file)
    if (sha !== t.sha256) {
      console.error(`FAIL: ${t.file}: sha256 mismatch (manifest ${t.sha256.slice(0, 16)}..., file ${sha.slice(0, 16)}...) - tampered or truncated backup`)
      bad++
    } else {
      console.log(`  ok ${t.file} (sha256 verified, ${t.rows} rows)`)
    }
  }
  if (bad) {
    console.error(`FAIL: ${bad} backup file(s) failed verification; nothing was restored.`)
    return 1
  }

  if (!DB_URL) {
    console.error(`FAIL: env ${TARGET_ENV} is not set. Put the TARGET connection string in a git-ignored .env.backup file as ${TARGET_ENV} and run: node --env-file=.env.backup scripts/prod/restore_db.mjs --from <dir> --target-url-env ${TARGET_ENV}  (see docs/BACKUP-AND-RESTORE.md)`)
    return 1
  }
  const redact = (s) => String(s).split(DB_URL).join('<redacted connection string>')

  const client = new pg.Client({ connectionString: DB_URL, application_name: 'truckopti-restore' })
  try {
    await client.connect()

    // 2. the target must already have the schema (tables and columns) from `supabase db push`
    for (const t of manifest.tables) {
      const key = `${t.schema}.${t.table}`
      if (!(await client.query('SELECT to_regclass($1) IS NOT NULL AS ok', [key])).rows[0].ok) {
        console.error(`FAIL: ${key} does not exist on the target. Create the schema first with \`supabase db push\` (this tool restores DATA only).`)
        return 1
      }
      const have = new Set(
        (await client.query(
          `SELECT a.attname AS name FROM pg_attribute a WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped`,
          [key]
        )).rows.map((r) => r.name)
      )
      const missing = t.columns.map((c) => c.name).filter((c) => !have.has(c))
      if (missing.length) {
        console.error(`FAIL: ${key} is missing column(s) ${missing.join(', ')}: the target schema does not match the backup. Run \`supabase db push\` first.`)
        return 1
      }
    }

    // 3. refuse a non-empty target
    const nonEmpty = []
    for (const t of manifest.tables) {
      const n = await countRows(client, t)
      if (n > 0) nonEmpty.push(`${t.schema}.${t.table} (${n} rows)`)
    }
    if (nonEmpty.length && !FORCE) {
      console.error(`FAIL: target is not empty: ${nonEmpty.join(', ')}. Restore into a target freshly created by \`supabase db push\`, or pass --force-empty-check-off if you really mean it.`)
      return 1
    }
    if (nonEmpty.length) console.log(`WARN: --force-empty-check-off: loading into non-empty tables: ${nonEmpty.join(', ')}`)

    // Can this server suspend triggers? Probed OUTSIDE any transaction: a denied SET would
    // abort it. Hosted servers without superuser deny it; dependency order still applies.
    let replica = false
    try {
      await client.query(`SELECT set_config('session_replication_role', 'replica', true)`)
      replica = true
    } catch {
      /* permission denied: load in dependency order without it */
    }
    console.log(
      replica
        ? 'INFO: session_replication_role = replica is available; foreign keys are suspended inside each per-table transaction.'
        : 'WARN: this server denies session_replication_role; loading in dependency order without it.'
    )

    // 4. dependency order from the TARGET's own foreign keys, restricted to backup tables
    const order = topoOrder(manifest.tables, await fkEdges(client))
    for (const key of order) {
      const t = manifest.tables.find((x) => `${x.schema}.${x.table}` === key)
      const loaded = await loadTable(client, t, fromDir, replica)
      console.log(`  loaded ${key}: ${loaded} rows`)
    }

    // 5. compare row counts against the manifest
    let fail = 0
    for (const t of manifest.tables) {
      const n = await countRows(client, t)
      if (n !== t.rows) fail++
      console.log(`${n === t.rows ? 'PASS' : 'FAIL'} ${t.schema}.${t.table} ${n}/${t.rows}`)
    }
    console.log(
      fail
        ? `FAIL: ${fail} table(s) have a row count different from the manifest.`
        : `restore ok: ${manifest.tables.length} tables verified against the manifest.`
    )
    console.log('note: sequences are not advanced by the restore; see docs/BACKUP-AND-RESTORE.md before inserting new rows into restored tables.')
    return fail ? 1 : 0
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
