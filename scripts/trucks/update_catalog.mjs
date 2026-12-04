#!/usr/bin/env node
/**
 * Truck catalog updater (roadmap #65). Zero dependencies. Never connects to a database.
 *
 * Reads a reviewed CSV of truck models (scripts/trucks/models.csv by default), validates units and
 * ranges, diffs the rows against the catalog, and writes a reviewed SQL file to
 * scripts/trucks/out/<date>.sql (git-ignored). A human reviews that file and runs it.
 *
 * Baseline for the diff:
 *   - --current <file.json>: rows exported from the live public.trucks table (preferred, it is the truth).
 *   - otherwise the repo seed parsed from frontend/src/lib/truckCatalog.ts (BUILTIN_TRUCK_CATALOG).
 *
 * Usage:
 *   node scripts/trucks/update_catalog.mjs [--csv <file>] [--current <json>] [--out <file.sql>]
 *                                          [--date YYYY-MM-DD] [--check-links]
 *
 * Exit codes: 0 ok, 1 validation or schema error (nothing written), 2 usage error,
 *             3 --check-links found a source URL that is not HTTP 200.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '..', '..')
const DEFAULT_CSV = join(HERE, 'models.csv')
const OUT_DIR = join(HERE, 'out')
const SEED_TS = join(REPO, 'frontend', 'src', 'lib', 'truckCatalog.ts')
const MIGRATIONS = join(REPO, 'supabase', 'migrations')

export const HEADER = [
  'maker',
  'model',
  'payload_kg',
  'cargo_length_m',
  'cargo_width_m',
  'cargo_height_m',
  'source_url',
  'checked_on',
]
/** Optional extra columns. cost_per_km is needed only to insert a brand-new model (NOT NULL in the table). */
export const OPTIONAL_HEADER = ['code', 'name_hi', 'cost_per_km']
export const LIMITS = { payloadKg: [500, 60000], dimensionM: [1, 15] }
/** Columns the generated SQL writes. Checked against the migrations so SQL never names a missing column. */
export const REQUIRED_DB_COLUMNS = ['code', 'name', 'name_hi', 'length', 'width', 'height', 'capacity', 'cost_per_km']

const PLAIN_NUMBER = /^\d+(\.\d+)?$/
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/* ---------- CSV ---------- */

/** RFC 4180-style parser: quoted fields, doubled quotes, CRLF or LF. Returns an array of string arrays. */
export function parseCsv(text) {
  const rows = []
  let row = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else quoted = false
      } else field += c
    } else if (c === '"') quoted = true
    else if (c === ',') {
      row.push(field)
      field = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else field += c
  }
  if (quoted) throw new Error('CSV ends inside a quoted field')
  if (field !== '' || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

/** Lowercase, non-alphanumerics to "_": "Ashok Leyland" + "19ft" -> "ashok_leyland_19ft". */
export function slugCode(maker, model) {
  return `${maker} ${model}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
}

/** Validates one model row. Returns { entry, errors }. entry is null when any error is found. */
export function validateRow(raw, lineNo) {
  const errors = []
  const err = (msg) => errors.push(`line ${lineNo}: ${msg}`)
  const get = (k) => (raw[k] ?? '').trim()

  const maker = get('maker')
  const model = get('model')
  if (!maker) err('maker is empty')
  if (!model) err('model is empty')

  const payloadText = get('payload_kg')
  let payloadKg = NaN
  if (!PLAIN_NUMBER.test(payloadText)) {
    err(`payload_kg must be a plain number in kg with no unit (got "${payloadText}")`)
  } else {
    payloadKg = Number(payloadText)
    const [lo, hi] = LIMITS.payloadKg
    if (payloadKg < lo || payloadKg > hi) err(`payload_kg ${payloadKg} outside ${lo}-${hi} kg`)
  }

  const dims = {}
  for (const [key, col] of [
    ['lengthM', 'cargo_length_m'],
    ['widthM', 'cargo_width_m'],
    ['heightM', 'cargo_height_m'],
  ]) {
    const text = get(col)
    dims[key] = NaN
    if (!PLAIN_NUMBER.test(text)) {
      err(`${col} must be a plain number in metres with no unit (got "${text}")`)
      continue
    }
    const value = Number(text)
    const [lo, hi] = LIMITS.dimensionM
    if (value < lo || value > hi) {
      const hint = value > hi ? ' (looks like mm or ft; the column is metres)' : ''
      err(`${col} ${value} outside ${lo}-${hi} m${hint}`)
    } else dims[key] = value
  }

  const sourceUrl = get('source_url')
  let parsedUrl = null
  try {
    parsedUrl = new URL(sourceUrl)
  } catch {
    parsedUrl = null
  }
  if (!parsedUrl || parsedUrl.protocol !== 'https:' || /\s/.test(sourceUrl)) {
    err(`source_url must be an https URL with no spaces (got "${sourceUrl}")`)
  }

  const checkedOn = get('checked_on')
  if (!DATE_RE.test(checkedOn) || Number.isNaN(Date.parse(checkedOn))) {
    err(`checked_on must be YYYY-MM-DD (got "${checkedOn}")`)
  }

  const codeText = get('code') || (maker && model ? slugCode(maker, model) : '')
  if (!/^[a-z0-9_]+$/.test(codeText)) err(`code must match [a-z0-9_]+ (got "${codeText}")`)

  const costText = get('cost_per_km')
  let costPerKm = null
  if (costText !== '') {
    if (!PLAIN_NUMBER.test(costText)) err(`cost_per_km must be a plain number of rupees (got "${costText}")`)
    else costPerKm = Number(costText)
  }

  if (errors.length) return { entry: null, errors }
  const name = `${maker} ${model}`
  return {
    entry: {
      code: codeText,
      maker,
      model,
      name,
      nameHi: get('name_hi') || name,
      lengthM: dims.lengthM,
      widthM: dims.widthM,
      heightM: dims.heightM,
      payloadKg,
      costPerKm,
      sourceUrl,
      checkedOn,
      line: lineNo,
    },
    errors: [],
  }
}

/** Parses the models CSV. Lines starting with # are comments. Returns { entries, errors }. */
export function readModels(text) {
  const body = text
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith('#'))
    .join('\n')
  const rows = parseCsv(body).filter((r) => r.some((cell) => cell.trim() !== ''))
  if (rows.length === 0) return { entries: [], errors: ['CSV is empty: expected a header row'] }

  const header = rows[0].map((h) => h.trim())
  const missing = HEADER.filter((h) => !header.includes(h))
  if (missing.length) return { entries: [], errors: [`CSV header is missing: ${missing.join(', ')}`] }
  const unknown = header.filter((h) => !HEADER.includes(h) && !OPTIONAL_HEADER.includes(h))
  if (unknown.length) return { entries: [], errors: [`CSV header has unknown columns: ${unknown.join(', ')}`] }

  const entries = []
  const errors = []
  const seen = new Map()
  for (let r = 1; r < rows.length; r++) {
    const cells = rows[r]
    const raw = {}
    header.forEach((h, idx) => (raw[h] = cells[idx] ?? ''))
    const lineNo = r + 1
    const { entry, errors: rowErrors } = validateRow(raw, lineNo)
    errors.push(...rowErrors)
    if (!entry) continue
    if (seen.has(entry.code)) {
      errors.push(`line ${lineNo}: code "${entry.code}" already used on line ${seen.get(entry.code)}`)
      continue
    }
    seen.set(entry.code, lineNo)
    entries.push(entry)
  }
  return { entries, errors }
}

/* ---------- Repo schema and seed ---------- */

/** Parses the built-in seed list (BUILTIN_TRUCK_CATALOG) into DB-shaped rows. Throws if the shape changed. */
export function parseSeedCatalog(tsText) {
  const re =
    /\{ code: '([^']+)', name: '([^']+)', nameHi: '([^']+)', lengthM: ([\d.]+), widthM: ([\d.]+), heightM: ([\d.]+), payloadKg: ([\d.]+), costPerKm: ([\d.]+) \}/g
  const rows = []
  for (const m of tsText.matchAll(re)) {
    rows.push({
      code: m[1],
      name: m[2],
      name_hi: m[3],
      length: Number(m[4]),
      width: Number(m[5]),
      height: Number(m[6]),
      capacity: Number(m[7]),
      cost_per_km: Number(m[8]),
    })
  }
  if (rows.length === 0) throw new Error(`no seed rows parsed from ${relative(REPO, SEED_TS)}; the format changed`)
  return rows
}

/** Column names of public.trucks, from CREATE TABLE and ALTER ... ADD COLUMN across all migrations. */
export function trucksColumns(migrationTexts) {
  const cols = new Set()
  for (const text of migrationTexts) {
    const block = text.match(/CREATE TABLE IF NOT EXISTS public\.trucks \(([\s\S]*?)\n\);/)
    if (block) {
      for (const line of block[1].split('\n')) {
        const m = line.trim().match(/^([a-z_]+)\s/i)
        if (m && !/^(primary|unique|constraint|check|foreign)$/i.test(m[1])) cols.add(m[1].toLowerCase())
      }
    }
    for (const m of text.matchAll(/ALTER TABLE (?:public\.)?trucks\s+ADD COLUMN IF NOT EXISTS (\w+)/gi)) {
      cols.add(m[1].toLowerCase())
    }
  }
  return cols
}

/* ---------- Diff and SQL ---------- */

const SPEC_FIELDS = [
  ['lengthM', 'length'],
  ['widthM', 'width'],
  ['heightM', 'height'],
  ['payloadKg', 'capacity'],
]

/**
 * Compares validated entries with current DB-shaped rows (matched by code).
 * Returns { added, changed, unchanged, blocked, orphans }. Rows missing from the CSV are reported, never deleted.
 */
export function diffCatalog(entries, currentRows) {
  const byCode = new Map(currentRows.map((r) => [String(r.code), r]))
  const out = { added: [], changed: [], unchanged: [], blocked: [], orphans: [] }
  const csvCodes = new Set(entries.map((e) => e.code))
  for (const e of entries) {
    const cur = byCode.get(e.code)
    if (!cur) {
      if (e.costPerKm === null) {
        out.blocked.push({ entry: e, reason: 'new model needs cost_per_km (NOT NULL in public.trucks); add it to the CSV' })
      } else out.added.push(e)
      continue
    }
    const fields = []
    for (const [ek, dk] of SPEC_FIELDS) {
      const from = cur[dk] === null || cur[dk] === undefined ? null : Number(cur[dk])
      if (from !== e[ek]) fields.push({ field: dk, from, to: e[ek] })
    }
    if (fields.length) out.changed.push({ entry: e, fields })
    else out.unchanged.push(e)
  }
  for (const r of currentRows) if (!csvCodes.has(String(r.code))) out.orphans.push(String(r.code))
  return out
}

const sqlString = (s) => `'${String(s).replace(/'/g, "''")}'`
const sqlNumber = (n) => {
  if (!Number.isFinite(n)) throw new Error(`non-finite number in SQL: ${n}`)
  return String(n)
}

/** Builds the reviewed SQL text. Every statement has a source comment. Nothing is executed here. */
export function buildSql({ diff, date, csvLabel, baselineLabel }) {
  const lines = []
  lines.push(`-- Truck catalog update for public.trucks, generated ${date} from ${csvLabel}.`)
  lines.push(`-- Baseline: ${baselineLabel}.`)
  lines.push('-- REVIEW EVERY STATEMENT. This file was generated, not run. Run it yourself, in the SQL editor,')
  lines.push('-- against the approved project. Rollback: restore the previous values from the baseline above.')
  lines.push('')
  const statements = []
  for (const e of diff.added) {
    statements.push(
      `-- ADD ${e.name} (cited: ${e.sourceUrl}, checked ${e.checkedOn})`,
      `INSERT INTO public.trucks (code, name, name_hi, length, width, height, capacity, cost_per_km) VALUES (` +
        `${sqlString(e.code)}, ${sqlString(e.name)}, ${sqlString(e.nameHi)}, ${sqlNumber(e.lengthM)}, ` +
        `${sqlNumber(e.widthM)}, ${sqlNumber(e.heightM)}, ${sqlNumber(e.payloadKg)}, ${sqlNumber(e.costPerKm)});`,
      '',
    )
  }
  for (const { entry: e, fields } of diff.changed) {
    const diffNote = fields.map((f) => `${f.field} ${f.from} -> ${f.to}`).join('; ')
    statements.push(
      `-- UPDATE ${e.name}: ${diffNote} (cited: ${e.sourceUrl}, checked ${e.checkedOn})`,
      `UPDATE public.trucks SET length = ${sqlNumber(e.lengthM)}, width = ${sqlNumber(e.widthM)}, ` +
        `height = ${sqlNumber(e.heightM)}, capacity = ${sqlNumber(e.payloadKg)}, updated_at = NOW() ` +
        `WHERE code = ${sqlString(e.code)};`,
      '',
    )
  }
  if (statements.length) {
    lines.push('BEGIN;', '', ...statements, 'COMMIT;')
  } else {
    lines.push('-- No statements: every CSV model already matches the baseline.')
  }
  lines.push('')
  if (diff.blocked.length) {
    lines.push('-- BLOCKED (left out of the statements above):')
    for (const b of diff.blocked) lines.push(`--   ${b.entry.name} (${b.entry.code}): ${b.reason}`)
    lines.push('')
  }
  if (diff.orphans.length) {
    lines.push('-- NOT IN CSV (left unchanged; this script never deletes):')
    for (const c of diff.orphans) lines.push(`--   ${c}`)
    lines.push('')
  }
  return lines.join('\n')
}

/* ---------- Link check ---------- */

/** HEAD-requests each URL (falls back to GET when HEAD is refused). Only HTTP 200 counts as ok. */
export async function checkLinks(urls, fetchImpl = fetch, timeoutMs = 15000) {
  const results = []
  for (const url of urls) {
    let status = null
    let error = null
    try {
      let res = await fetchImpl(url, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) })
      if (res.status === 405 || res.status === 501) {
        res = await fetchImpl(url, { method: 'GET', redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) })
        await res.body?.cancel()
      }
      status = res.status
    } catch (e) {
      error = e?.cause?.code ?? e?.message ?? String(e)
    }
    results.push({ url, status, ok: status === 200, error })
  }
  return results
}

/* ---------- CLI ---------- */

function parseArgs(argv) {
  const opts = { csv: DEFAULT_CSV, current: null, out: null, date: null, checkLinks: false, help: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const next = () => {
      const v = argv[++i]
      if (v === undefined) throw new Error(`${a} needs a value`)
      return v
    }
    if (a === '--csv') opts.csv = resolve(next())
    else if (a === '--current') opts.current = resolve(next())
    else if (a === '--out') opts.out = resolve(next())
    else if (a === '--date') opts.date = next()
    else if (a === '--check-links') opts.checkLinks = true
    else if (a === '--help' || a === '-h') opts.help = true
    else throw new Error(`unknown argument: ${a}`)
  }
  return opts
}

const USAGE = `Usage: node scripts/trucks/update_catalog.mjs [--csv <file>] [--current <json>] [--out <file.sql>]
                                       [--date YYYY-MM-DD] [--check-links]`

export async function main(argv) {
  let opts
  try {
    opts = parseArgs(argv)
  } catch (e) {
    console.error(`${e.message}\n${USAGE}`)
    return 2
  }
  if (opts.help) {
    console.log(USAGE)
    return 0
  }
  const date = opts.date ?? new Date().toISOString().slice(0, 10)
  if (!DATE_RE.test(date) || Number.isNaN(Date.parse(date))) {
    console.error(`--date must be YYYY-MM-DD (got "${date}")`)
    return 2
  }
  if (!existsSync(opts.csv)) {
    console.error(`CSV not found: ${opts.csv}`)
    return 2
  }

  const { entries, errors } = readModels(readFileSync(opts.csv, 'utf8'))
  if (errors.length) {
    console.error(`CSV has ${errors.length} problem(s); nothing written:`)
    for (const e of errors) console.error(`  - ${e}`)
    return 1
  }

  const migrationTexts = readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql'))
    .map((f) => readFileSync(join(MIGRATIONS, f), 'utf8'))
  const cols = trucksColumns(migrationTexts)
  const notInSchema = REQUIRED_DB_COLUMNS.filter((c) => !cols.has(c))
  if (notInSchema.length) {
    console.error(`public.trucks is missing columns the SQL needs: ${notInSchema.join(', ')}. Nothing written.`)
    return 1
  }

  let current
  let baselineLabel
  if (opts.current) {
    let parsed
    try {
      parsed = JSON.parse(readFileSync(opts.current, 'utf8'))
    } catch (e) {
      console.error(`--current is not valid JSON: ${e.message}`)
      return 1
    }
    if (!Array.isArray(parsed) || parsed.some((r) => !r || typeof r.code !== 'string')) {
      console.error('--current must be a JSON array of rows, each with a string "code"')
      return 1
    }
    current = parsed
    baselineLabel = `live rows in ${opts.current}`
  } else {
    current = parseSeedCatalog(readFileSync(SEED_TS, 'utf8'))
    baselineLabel = `repo seed ${relative(REPO, SEED_TS)} (pass --current for the live table)`
  }

  const diff = diffCatalog(entries, current)
  const outPath = opts.out ?? join(OUT_DIR, `${date}.sql`)
  mkdirSync(dirname(outPath), { recursive: true })
  const sql = buildSql({
    diff,
    date,
    csvLabel: relative(REPO, opts.csv).replace(/\\/g, '/'),
    baselineLabel,
  })
  writeFileSync(outPath, sql)

  console.log(`Baseline: ${baselineLabel}`)
  console.log(`Models in CSV: ${entries.length}`)
  for (const e of diff.added) console.log(`  ADD       ${e.name} (${e.code})  source: ${e.sourceUrl}`)
  for (const { entry: e, fields } of diff.changed) {
    console.log(`  UPDATE    ${e.name} (${e.code})  ${fields.map((f) => `${f.field} ${f.from}->${f.to}`).join(', ')}  source: ${e.sourceUrl}`)
  }
  for (const e of diff.unchanged) console.log(`  unchanged ${e.name} (${e.code})  source: ${e.sourceUrl}`)
  for (const b of diff.blocked) console.log(`  BLOCKED   ${b.entry.name} (${b.entry.code}): ${b.reason}`)
  if (diff.orphans.length) console.log(`  not in CSV, left unchanged: ${diff.orphans.join(', ')}`)
  console.log(`SQL written (not executed): ${relative(REPO, outPath).replace(/\\/g, '/')}`)

  if (opts.checkLinks) {
    const urls = [...new Set(entries.map((e) => e.sourceUrl))]
    console.log(`Checking ${urls.length} source URL(s)...`)
    const results = await checkLinks(urls)
    let bad = 0
    for (const r of results) {
      if (!r.ok) bad++
      console.log(`  ${r.ok ? 'OK   ' : 'FLAG '} ${r.status ?? 'error'}${r.error ? ` (${r.error})` : ''}  ${r.url}`)
    }
    if (bad) {
      console.log(`${bad} source page(s) not HTTP 200: check whether the spec changed or moved before using these rows.`)
      return 3
    }
  }
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(e?.stack ?? e)
      process.exit(1)
    },
  )
}
