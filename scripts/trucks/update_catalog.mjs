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
/**
 * Optional extra columns. cost_per_km is needed only to insert a brand-new model (NOT NULL in the table).
 * Payload columns (issue 65): payload_kg may be blank when the payload is corroborated by two or more
 * independent sources listed in source_urls, with one value per source in payload_values_kg (same order).
 * source_group (optional, one per source) collapses sources from one dealer group into one source.
 * gvw_kg and kerb_weight_kg let the rule report a derived value; a derived value is never written as payload.
 */
export const OPTIONAL_HEADER = [
  'code',
  'name_hi',
  'cost_per_km',
  'source_urls',
  'payload_values_kg',
  'source_group',
  'payload_source_hint',
  'gvw_kg',
  'kerb_weight_kg',
]
export const LIMITS = { payloadKg: [500, 60000], dimensionM: [1, 15] }
/** Two payload values "agree" when they differ by at most this percentage of the smaller one. */
export const PAYLOAD_AGREE_PCT = 5
/** payload_source values. maker and corroborated are written; unverified and derived are never written. */
export const PAYLOAD_STATUSES = ['maker', 'corroborated', 'unverified', 'derived']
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

const round2 = (n) => Math.round(n * 100) / 100

/** Median of a non-empty list of numbers (mean of the two middle values when the count is even). */
export function median(values) {
  const s = [...values].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

/** Spread of a non-empty list as a percentage of its smallest value: (max - min) / min * 100. */
export function spreadPct(values) {
  const lo = Math.min(...values)
  const hi = Math.max(...values)
  return ((hi - lo) / lo) * 100
}

/**
 * The payload rule (issue 65). Pure: no I/O.
 *
 * - makerKg (the maker's own page) wins when present: source "maker".
 * - Otherwise sources is [{ url, group, kg }]. A source without a value (kg null) is ignored. Sources that share
 *   a group (a dealer group, or the URL when no group is given) count as ONE independent source; their values
 *   must agree within PAYLOAD_AGREE_PCT and the group's value is their median.
 * - Two or more independent groups whose values all agree within PAYLOAD_AGREE_PCT: source "corroborated",
 *   kg = median of the group values.
 * - One group, or values that disagree: source "unverified", kg null.
 * - No value at all but gvwKg and kerbKg given: source "derived", kg null. derivedKg holds GVW minus kerb weight.
 *   A derived value is never written as payload, even when it agrees with a corroborated value.
 *
 * Returns { kg, source, reason, derivedKg, values, groups }. values are the sources that carried a value.
 */
export function resolvePayload({ makerKg = null, sources = [], gvwKg = null, kerbKg = null } = {}) {
  const values = sources.filter((s) => s.kg !== null && s.kg !== undefined)
  const derivedKg = gvwKg !== null && kerbKg !== null && gvwKg > kerbKg ? round2(gvwKg - kerbKg) : null
  if (makerKg !== null && makerKg !== undefined) {
    return { kg: makerKg, source: 'maker', reason: '', derivedKg, values, groups: 0 }
  }

  const groups = new Map()
  for (const s of values) {
    const key = s.group || s.url
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(s.kg)
  }
  const tolerance = 1e-9
  const unverified = (reason) => ({ kg: null, source: 'unverified', reason, derivedKg, values, groups: groups.size })

  const reps = []
  for (const [key, kgs] of groups) {
    const spread = spreadPct(kgs)
    if (spread > PAYLOAD_AGREE_PCT + tolerance) {
      return unverified(`sources in group "${key}" disagree by ${spread.toFixed(1)}% (more than ${PAYLOAD_AGREE_PCT}%)`)
    }
    reps.push(median(kgs))
  }

  if (reps.length === 0) {
    if (derivedKg !== null) {
      return {
        kg: null,
        source: 'derived',
        reason: `no source cites a payload; GVW minus kerb weight is ${derivedKg} kg (derived, not written)`,
        derivedKg,
        values,
        groups: 0,
      }
    }
    return unverified('no source cites a payload value')
  }
  if (reps.length < 2) {
    const note = derivedKg !== null ? `; GVW minus kerb weight is ${derivedKg} kg and is not used` : ''
    return unverified(`single source: a second independent source is needed to corroborate${note}`)
  }

  const spread = spreadPct(reps)
  if (spread > PAYLOAD_AGREE_PCT + tolerance) {
    return unverified(`independent sources disagree by ${spread.toFixed(1)}% (more than ${PAYLOAD_AGREE_PCT}%)`)
  }
  return { kg: median(reps), source: 'corroborated', reason: '', derivedKg, values, groups: reps.length }
}

/** True when text is an https URL with no whitespace. */
export function isHttpsUrl(text) {
  try {
    return new URL(text).protocol === 'https:' && !/\s/.test(text)
  } catch {
    return false
  }
}

/** Splits a pipe-separated cell. A blank cell gives []. Empty pieces are kept so value positions line up. */
export function splitPipe(text) {
  return text === '' ? [] : text.split('|').map((s) => s.trim())
}

/** Checks one kg cell. Returns the number, or null for a blank cell when blankOk. Reports errors through onError. */
function kgCell(text, col, onError, blankOk = false) {
  if (text === '' && blankOk) return null
  if (!PLAIN_NUMBER.test(text)) {
    onError(`${col} must be a plain number in kg with no unit (got "${text}")`)
    return NaN
  }
  const value = Number(text)
  const [lo, hi] = LIMITS.payloadKg
  if (value < lo || value > hi) {
    onError(`${col} ${value} outside ${lo}-${hi} kg`)
    return NaN
  }
  return value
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

  // Maker's own page value. Blank is allowed now: the rule then decides from corroborating sources.
  const makerKg = kgCell(get('payload_kg'), 'payload_kg', err, true)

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
  if (!isHttpsUrl(sourceUrl)) err(`source_url must be an https URL with no spaces (got "${sourceUrl}")`)

  // Every source cited for the payload. Without source_urls the only source is the maker's page.
  const urlsRaw = get('source_urls')
  const sourceUrls = urlsRaw === '' ? [sourceUrl] : splitPipe(urlsRaw)
  if (urlsRaw !== '') {
    if (sourceUrls[0] !== sourceUrl) err('source_urls must list source_url first')
    for (const u of sourceUrls) {
      if (!isHttpsUrl(u)) err(`source_urls entries must be https URLs with no spaces (got "${u}")`)
    }
  }

  // One payload value per source, same order as source_urls. Blank means that source gives no value.
  const valuesRaw = get('payload_values_kg')
  const valueTexts = valuesRaw === '' ? sourceUrls.map(() => '') : splitPipe(valuesRaw)
  if (valuesRaw !== '' && valueTexts.length !== sourceUrls.length) {
    err(`payload_values_kg has ${valueTexts.length} value(s) but source_urls has ${sourceUrls.length}; they must match one-to-one`)
  }
  const groupsRaw = get('source_group')
  const groupTexts = groupsRaw === '' ? sourceUrls.map(() => '') : splitPipe(groupsRaw)
  if (groupsRaw !== '' && groupTexts.length !== sourceUrls.length) {
    err(`source_group has ${groupTexts.length} value(s) but source_urls has ${sourceUrls.length}; they must match one-to-one`)
  }
  const sources = sourceUrls.map((url, i) => ({
    url,
    group: groupTexts[i] || url,
    kg: kgCell(valueTexts[i] ?? '', `payload_values_kg[${i + 1}]`, err, true),
  }))

  // Optional GVW and kerb weight, for the derived value only. Both or neither.
  const gvwKg = kgCell(get('gvw_kg'), 'gvw_kg', err, true)
  const kerbKg = kgCell(get('kerb_weight_kg'), 'kerb_weight_kg', err, true)
  if ((gvwKg === null) !== (kerbKg === null)) err('gvw_kg and kerb_weight_kg must be given together, or neither')
  else if (gvwKg !== null && kerbKg !== null && !(gvwKg > kerbKg)) err('gvw_kg must be greater than kerb_weight_kg')

  const hint = get('payload_source_hint')
  if (hint !== '' && !PAYLOAD_STATUSES.includes(hint)) {
    err(`payload_source_hint must be one of ${PAYLOAD_STATUSES.join(', ')} (got "${hint}")`)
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

  const resolved = resolvePayload({ makerKg, sources, gvwKg, kerbKg })
  if (hint !== '' && hint !== resolved.source) {
    const why = resolved.reason ? ` (${resolved.reason})` : ''
    return {
      entry: null,
      errors: [`line ${lineNo}: payload_source_hint "${hint}" does not match the rule result "${resolved.source}"${why}`],
    }
  }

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
      payloadKg: resolved.kg,
      payloadSource: resolved.source,
      payloadReason: resolved.reason,
      payloadGroups: resolved.groups,
      payloadValues: resolved.values,
      derivedKg: resolved.derivedKg,
      costPerKm,
      sourceUrl,
      sourceUrls,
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
      // An unverified or derived payload is not written, so it is never a change to the stored capacity.
      if (ek === 'payloadKg' && e.payloadKg === null) continue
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

/** Every entry in a diff, in one list. */
export function allEntries(diff) {
  return [...diff.added, ...diff.changed.map((c) => c.entry), ...diff.unchanged, ...diff.blocked.map((b) => b.entry)]
}

/** Entries whose payload is NULL (unverified or derived). These are never written and are excluded from defaults. */
export function payloadHeld(entries) {
  return entries.filter((e) => e.payloadKg === null)
}

/** One-line payload status for the console report. */
export function payloadTag(e) {
  if (e.payloadKg === null) return `payload NULL (${e.payloadSource})`
  return `payload ${e.payloadKg} kg (${e.payloadSource}${e.payloadSource === 'corroborated' ? `, ${e.payloadGroups} sources` : ''})`
}

/** Source comment lines for a payload. Maker payloads need none. */
function payloadCommentLines(e) {
  if (e.payloadSource === 'corroborated') {
    const supporting = e.payloadValues.map((v) => `${v.url} = ${v.kg} kg`).join('; ')
    return [
      `-- PAYLOAD corroborated: ${e.payloadKg} kg, median of ${e.payloadGroups} independent sources (${supporting}; ` +
        `all cited: ${e.sourceUrls.join(' ')}; fetched ${e.checkedOn})`,
    ]
  }
  if (e.payloadSource === 'unverified') {
    return [`-- UNVERIFIED payload for ${e.code}: NULL, not written. ${e.payloadReason}. Cited: ${e.sourceUrls.join(' ')}`]
  }
  if (e.payloadSource === 'derived') {
    return [`-- DERIVED payload for ${e.code}: NULL, not written (derived values are never payload). ${e.payloadReason}`]
  }
  return []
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
    const cite = `-- ADD ${e.name} (cited: ${e.sourceUrl}, checked ${e.checkedOn})`
    const payload = e.payloadKg === null ? 'NULL' : sqlNumber(e.payloadKg)
    const insert =
      `INSERT INTO public.trucks (code, name, name_hi, length, width, height, capacity, cost_per_km) VALUES (` +
      `${sqlString(e.code)}, ${sqlString(e.name)}, ${sqlString(e.nameHi)}, ${sqlNumber(e.lengthM)}, ` +
      `${sqlNumber(e.widthM)}, ${sqlNumber(e.heightM)}, ${payload}, ${sqlNumber(e.costPerKm)});`
    statements.push(cite, ...payloadCommentLines(e))
    if (e.payloadKg === null) {
      // public.trucks.capacity is NOT NULL, so this INSERT would fail and roll back the whole transaction.
      // It stays as a comment until a verified payload exists or a migration makes capacity nullable.
      statements.push('-- HELD: capacity is NOT NULL in public.trucks, so this INSERT is commented out.', `-- ${insert}`, '')
    } else statements.push(insert, '')
  }
  for (const { entry: e, fields } of diff.changed) {
    const diffNote = fields.map((f) => `${f.field} ${f.from} -> ${f.to}`).join('; ')
    const sets = [`length = ${sqlNumber(e.lengthM)}`, `width = ${sqlNumber(e.widthM)}`, `height = ${sqlNumber(e.heightM)}`]
    if (e.payloadKg !== null) sets.push(`capacity = ${sqlNumber(e.payloadKg)}`)
    sets.push('updated_at = NOW()')
    statements.push(
      `-- UPDATE ${e.name}: ${diffNote} (cited: ${e.sourceUrl}, checked ${e.checkedOn})`,
      ...payloadCommentLines(e),
      `UPDATE public.trucks SET ${sets.join(', ')} WHERE code = ${sqlString(e.code)};`,
      '',
    )
  }
  if (statements.length) {
    lines.push('BEGIN;', '', ...statements, 'COMMIT;')
  } else if (diff.blocked.length) {
    lines.push('-- No statements: the models below are BLOCKED and nothing else differs from the baseline.')
  } else {
    lines.push('-- No statements: every CSV model already matches the baseline.')
  }
  lines.push('')
  for (const { entry: e, reason } of diff.blocked) {
    lines.push(`-- BLOCKED ${e.code} (${e.name}): ${reason}`)
  }
  if (diff.blocked.length) lines.push('')
  const held = payloadHeld(allEntries(diff))
  if (held.length) {
    lines.push('-- PAYLOAD REVIEW: these payloads are NULL and were not written. Check each source by hand.')
    lines.push('-- Set a value only after two independent sources agree within 5%, or from the maker page.')
    for (const e of held) {
      lines.push(`--   ${e.code} [${e.payloadSource}] ${e.name}: ${e.payloadReason}. Cited: ${e.sourceUrls.join(' ')}`)
    }
    lines.push('')
  }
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
  for (const e of diff.added) console.log(`  ADD       ${e.name} (${e.code})  ${payloadTag(e)}  source: ${e.sourceUrl}`)
  for (const { entry: e, fields } of diff.changed) {
    console.log(`  UPDATE    ${e.name} (${e.code})  ${fields.map((f) => `${f.field} ${f.from}->${f.to}`).join(', ')}  ${payloadTag(e)}  source: ${e.sourceUrl}`)
  }
  for (const e of diff.unchanged) console.log(`  unchanged ${e.name} (${e.code})  ${payloadTag(e)}  source: ${e.sourceUrl}`)
  for (const b of diff.blocked) console.log(`  BLOCKED   ${b.entry.name} (${b.entry.code}): ${b.reason}`)
  if (diff.orphans.length) console.log(`  not in CSV, left unchanged: ${diff.orphans.join(', ')}`)
  const held = payloadHeld(allEntries(diff))
  if (held.length) {
    console.log(`PAYLOAD REVIEW: ${held.length} row(s) have a NULL payload and were not written:`)
    for (const e of held) {
      console.log(`  ${e.code} [${e.payloadSource}] ${e.payloadReason}`)
      console.log(`    sources: ${e.sourceUrls.join(' ')}`)
    }
  }
  console.log(`SQL written (not executed): ${relative(REPO, outPath).replace(/\\/g, '/')}`)

  if (opts.checkLinks) {
    const urls = [...new Set(entries.flatMap((e) => e.sourceUrls))]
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
