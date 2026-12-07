#!/usr/bin/env node
/**
 * MONEY-1: agency freight invoice numbers must fit CGST Rule 46(b): at most 16 characters, only letters, digits,
 * '-' and '/', unique within the financial year (supabase/migrations/20261210030000_invoice_number_16_chars.sql).
 * PGlite battery.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the supabase/migrations chain up to
 * the migration under test, issues one invoice in the old 18-character format, then applies the rest of the chain
 * and calls agency_invoice_issue the way PostgREST does: `SET ROLE authenticated` with `request.jwt.claims`.
 *
 * Contract under test:
 *   - A newly issued number is 'INV/<yy-yy>/<000001>' (16 characters), matches ^[A-Za-z0-9/-]{1,16}$.
 *   - Numbers are unique and sequential within the agency and the financial year, and the series continues from
 *     the numbers already issued in that year (the per-agency, per-FY sequence is kept).
 *   - Each agency has its own series.
 *   - An invoice issued before the migration keeps its number unchanged (no rewrite of history).
 *   - Past 999999 the issue raises a clear error instead of truncating or exceeding 16 characters, writes no
 *     invoice and does not advance the sequence.
 *   - A direct insert of a number that breaks the rule is refused at the table (service role included).
 *   - Signature, SECURITY DEFINER and grants are unchanged.
 *
 * Evidence class: local DB only (PGlite, single session). No hosted PostgREST behaviour.
 *
 * Usage:  node scripts/invoice_number_16_chars.db.test.mjs   (from the repo root)
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BOOTSTRAP } from './_pgliteBootstrap.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(here, '..')
const PGLITE_BASE = join(REPO_ROOT, 'frontend', 'node_modules', '@electric-sql', 'pglite')
const MIGRATIONS_DIR = join(REPO_ROOT, 'supabase', 'migrations')
const MIGRATION_UNDER_TEST = '20261210030000_invoice_number_16_chars.sql'

if (!existsSync(PGLITE_BASE)) {
  console.error('FAIL: PGlite not found at ' + PGLITE_BASE + ' — run `npm ci` in frontend/ first.')
  process.exit(1)
}

const { PGlite } = await import(pathToFileURL(join(PGLITE_BASE, 'dist', 'index.js')).href)
const { uuid_ossp } = await import(pathToFileURL(join(PGLITE_BASE, 'dist', 'contrib', 'uuid_ossp.js')).href)

const db = await PGlite.create({ extensions: { uuid_ossp } })
const results = []
const GSTIN = '27ABCDE1234F1Z5'
const RULE_46B = /^[A-Za-z0-9/-]{1,16}$/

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
const uid = () => `00000000-0000-4000-9000-${String(++seq).padStart(12, '0')}`
let nonce = 0
const nx = (prefix) => `${prefix}-${++nonce}`

async function su(sql, params = []) {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', '{}', false)`)
  return db.query(sql, params)
}

async function suOne(sql, params = []) {
  return (await su(sql, params)).rows[0]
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

async function raisedWith(fn) {
  try {
    await fn()
    return null
  } catch (error) {
    return firstLine(error)
  }
}

async function createUser(tag) {
  const id = uid()
  const email = `${tag}-${seq}@example.com`
  await su(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, '{}'::jsonb)`, [id, email])
  await su(`INSERT INTO public.users (id, email) VALUES ($1, $2)`, [id, email])
  return id
}

async function createAgency(ownerId, tag) {
  const id = uid()
  await su(
    `INSERT INTO public.transport_agencies (id, user_id, company_name, city, status, gstin, pan_number, contact_phone)
     VALUES ($1, $2, $3, 'Delhi', 'approved', $4, $5, '9999999999')`,
    [id, ownerId, `${tag} Transport Pvt Ltd`, `27ABCDE${1000 + seq}A1Z5`, `ABCDE${4000 + seq}Q`]
  )
  await su(
    `UPDATE public.transport_agencies SET gst_treatment = 'rcm_5', gst_treatment_confirmed_at = now(), gst_treatment_confirmed_by = $2 WHERE id = $1`,
    [id, ownerId]
  )
  return id
}

async function seedClient(agencyId) {
  const id = uid()
  await su(
    `INSERT INTO public.agency_client_agreements (id, agency_id, client_name, status, idempotency_key, client_gstin)
     VALUES ($1, $2, 'Registered client', 'active', $3, $4)`,
    [id, agencyId, nx('n-client'), GSTIN]
  )
  return id
}

const ISSUE_SQL = `SELECT public.agency_invoice_issue($1::uuid, $2::jsonb, $3::text, $4::text, $5::int, $6::boolean, $7::boolean, $8::text) AS r`
const LINES = JSON.stringify([{ description: 'Freight Pune to Delhi', quantity: 1, rate_paise: 100000 }])

const issueAs = (userId, clientId, key) =>
  asUser(userId, ISSUE_SQL, [clientId, LINES, '27', '27', 5, true, false, key]).then((r) => r.rows[0].r)

/** Indian financial year (Apr-Mar) of today's IST date: { long: '2026-27', short: '26-27' }. */
function fyNow() {
  const ist = new Date(Date.now() + 330 * 60_000)
  const y = ist.getUTCFullYear()
  const start = ist.getUTCMonth() + 1 >= 4 ? y : y - 1
  const two = (n) => String(n % 100).padStart(2, '0')
  return { long: `${start}-${two(start + 1)}`, short: `${two(start)}-${two(start + 1)}` }
}

function parseNew(num) {
  const m = /^INV\/(\d{2}-\d{2})\/(\d{6})$/.exec(String(num))
  return m ? { fy: m[1], seq: Number(m[2]) } : null
}

async function applyMigrations(files) {
  for (const file of files) {
    try {
      await db.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'))
    } catch (error) {
      throw new Error(`migration ${file} failed: ${firstLine(error)}`)
    }
  }
}

async function main() {
  await db.exec(BOOTSTRAP)
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
  const before = files.filter((f) => f < MIGRATION_UNDER_TEST)
  const rest = files.filter((f) => f >= MIGRATION_UNDER_TEST)
  await applyMigrations(before)

  // One invoice issued under the old numbering, before the migration under test.
  const owner = await createUser('nn')
  const agency = await createAgency(owner, 'Nn')
  const client = await seedClient(agency)
  const old = await issueAs(owner, client, nx('old'))
  if (!old || old.ok !== true) throw new Error(`pre-migration issue refused: ${JSON.stringify(old)}`)

  await applyMigrations(rest)
  console.log(`migrations applied: ${files.length} (last=${files[files.length - 1]}, under test present=${rest.includes(MIGRATION_UNDER_TEST)})`)

  const fy = fyNow()
  const numberOf = async (invoiceId) =>
    (await suOne(`SELECT invoice_number FROM public.agency_invoices WHERE id = $1`, [invoiceId])).invoice_number
  const issued = []

  await testCase('N1. the migration under test exists', async () => {
    expect(rest.includes(MIGRATION_UNDER_TEST), `${MIGRATION_UNDER_TEST} not found in supabase/migrations`)
  })

  await testCase('N2. an invoice issued before the migration keeps its old number unchanged', async () => {
    expect(old.invoice_number === `INV/${fy.long}/000001`, `pre-migration number ${old.invoice_number}`)
    expect((await numberOf(old.invoice_id)) === old.invoice_number, 'old invoice number was rewritten')
  })

  await testCase('N3. a new number is at most 16 characters and uses only Rule 46(b) characters', async () => {
    const r = await issueAs(owner, client, nx('n3'))
    expect(r.ok === true, JSON.stringify(r))
    issued.push(r)
    expect(r.invoice_number.length <= 16, `${r.invoice_number} is ${r.invoice_number.length} characters`)
    expect(RULE_46B.test(r.invoice_number), `${r.invoice_number} breaks ^[A-Za-z0-9/-]{1,16}$`)
    expect((await numberOf(r.invoice_id)) === r.invoice_number, 'stored number differs from the answer')
  })

  await testCase('N4. the new number is INV/<yy-yy>/<6 digits> and continues the FY series (2 after the old 1)', async () => {
    const p = parseNew(issued[0] && issued[0].invoice_number)
    expect(p, `unexpected format ${issued[0] && issued[0].invoice_number}`)
    expect(p.fy === fy.short && p.seq === 2, `got ${issued[0].invoice_number}, want INV/${fy.short}/000002`)
  })

  await testCase('N5. several issues are unique and sequential within the FY', async () => {
    for (let i = 0; i < 4; i++) {
      const r = await issueAs(owner, client, nx('n5'))
      expect(r.ok === true, JSON.stringify(r))
      issued.push(r)
    }
    const nums = issued.map((r) => r.invoice_number)
    expect(new Set(nums).size === nums.length, `duplicates: ${nums.join(', ')}`)
    const seqs = nums.map((n) => (parseNew(n) || {}).seq)
    expect(seqs.join(',') === '2,3,4,5,6', `sequence ${seqs.join(',')}`)
    expect(nums.every((n) => RULE_46B.test(n)), nums.join(', '))
  })

  await testCase('N6. a replay returns the same number and does not consume one', async () => {
    const key = nx('n6')
    const a = await issueAs(owner, client, key)
    const b = await issueAs(owner, client, key)
    expect(a.ok === true && b.ok === true && b.replay === true && b.invoice_number === a.invoice_number, JSON.stringify({ a, b }))
    expect((parseNew(a.invoice_number) || {}).seq === 7, a.invoice_number)
    const next = await issueAs(owner, client, nx('n6b'))
    expect((parseNew(next.invoice_number) || {}).seq === 8, next.invoice_number)
  })

  await testCase('N7. a second agency starts its own series at 000001', async () => {
    const owner2 = await createUser('nm')
    const agency2 = await createAgency(owner2, 'Nm')
    const client2 = await seedClient(agency2)
    const r = await issueAs(owner2, client2, nx('n7'))
    expect(r.ok === true && r.invoice_number === `INV/${fy.short}/000001`, JSON.stringify(r))
  })

  await testCase('N8. the 999999th number still issues and is 16 characters', async () => {
    await su(`UPDATE public.agency_invoice_sequences SET last_seq = 999998 WHERE agency_id = $1 AND fy = $2`, [agency, fy.long])
    const r = await issueAs(owner, client, nx('n8'))
    expect(r.ok === true && r.invoice_number === `INV/${fy.short}/999999`, JSON.stringify(r))
    expect(r.invoice_number.length === 16, r.invoice_number)
  })

  await testCase('N9. past 999999 the issue raises a clear error, writes nothing and keeps the sequence', async () => {
    const count = async () => Number((await suOne(`SELECT count(*)::int AS n FROM public.agency_invoices WHERE agency_id = $1`, [agency])).n)
    const before = await count()
    const e = await raisedWith(() => issueAs(owner, client, nx('n9')))
    expect(e !== null, 'issue past 999999 was accepted')
    expect(/invoice_number_exhausted|999999|16 characters/i.test(e), `unclear error: ${e}`)
    expect((await count()) === before, 'an invoice row was written')
    const s = await suOne(`SELECT last_seq FROM public.agency_invoice_sequences WHERE agency_id = $1 AND fy = $2`, [agency, fy.long])
    expect(Number(s.last_seq) === 999999, `sequence moved to ${s.last_seq}`)
  })

  await testCase('N10. a direct insert of a number over 16 characters is refused, even for the service role', async () => {
    const e = await raisedWith(() =>
      su(
        `INSERT INTO public.agency_invoices
           (id, agency_id, client_id, invoice_number, status, supplier_state_code, place_of_supply_state_code,
            gst_rate_pct, reverse_charge, subtotal_paise, cgst_paise, sgst_paise, igst_paise, round_off_paise,
            total_paise, paid_paise, version, idempotency_key)
         VALUES ($1, $2, $3, $4, 'issued', '27', '27', 5, true, 100000, 0, 0, 0, 0, 100000, 0, 1, $5)`,
        [uid(), agency, client, 'INV/2026-27/000077', nx('direct')]
      )
    )
    expect(e !== null && /16 characters|invoice_number/i.test(e), `direct long insert: ${e}`)
    const bad = await raisedWith(() =>
      su(
        `INSERT INTO public.agency_invoices
           (id, agency_id, client_id, invoice_number, status, supplier_state_code, place_of_supply_state_code,
            gst_rate_pct, reverse_charge, subtotal_paise, cgst_paise, sgst_paise, igst_paise, round_off_paise,
            total_paise, paid_paise, version, idempotency_key)
         VALUES ($1, $2, $3, $4, 'issued', '27', '27', 5, true, 100000, 0, 0, 0, 0, 100000, 0, 1, $5)`,
        [uid(), agency, client, 'INV 26_27#1', nx('direct')]
      )
    )
    expect(bad !== null, 'a number with a space, _ and # was accepted')
  })

  await testCase('N11. an old 18-character invoice can still be paid (the guard checks inserts only)', async () => {
    const { version } = await suOne(`SELECT version FROM public.agency_invoices WHERE id = $1`, [old.invoice_id])
    const r = (
      await asUser(
        owner,
        `SELECT public.agency_invoice_record_payment($1::uuid, $2::bigint, 'upi', 'UTR-N11', current_date, $3::int, $4::text) AS r`,
        [old.invoice_id, 1000, version, nx('n11')]
      )
    ).rows[0].r
    expect(r && r.ok === true, JSON.stringify(r))
    expect((await numberOf(old.invoice_id)) === old.invoice_number, 'old number changed')
  })

  await testCase('N12. signature, SECURITY DEFINER and grants are unchanged', async () => {
    const f = await suOne(
      `SELECT p.prosecdef, pg_get_function_identity_arguments(p.oid) AS args,
              has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
              has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = 'agency_invoice_issue'`
    )
    expect(f && f.prosecdef === true, JSON.stringify(f))
    expect(f.args.split(',').length === 9, f.args)
    expect(f.auth_exec === true && f.anon_exec === false, JSON.stringify(f))
    const n = await suOne(`SELECT count(*)::int AS n FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace WHERE s.nspname = 'public' AND p.proname = 'agency_invoice_issue'`)
    expect(Number(n.n) === 1, `${n.n} overloads`)
  })

  const failed = results.filter((r) => !r.pass)
  console.log(`\n${results.length - failed.length}/${results.length} cases passed`)
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('FATAL', error)
  process.exit(1)
})
