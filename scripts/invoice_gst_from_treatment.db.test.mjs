#!/usr/bin/env node
/**
 * Issue #71 follow-up: the GST rate and reverse-charge flag of an invoice are derived by the server from the
 * agency's confirmed GST treatment and the client's GSTIN (supabase/migrations/20261206010000_invoice_gst_from_treatment.sql).
 * PGlite battery.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the full supabase/migrations chain
 * and calls agency_invoice_issue the way PostgREST does: `SET ROLE authenticated` with `request.jwt.claims`.
 *
 * Derivation under test (client with a GSTIN = registered; without = unregistered consignee):
 *   unregistered consignee           rate 0,  reverse charge false (any treatment)
 *   rcm_5                            rate 5,  reverse charge true  (no tax computed)
 *   forward_5_no_itc                 rate 5,  reverse charge false
 *   forward_18_itc                   rate 18, reverse charge false
 *
 * Contract under test:
 *   - Each treatment, with the honest caller values, is stored with the derived values and no override.
 *   - A forged caller rate or reverse-charge flag is OVERRIDDEN: the stored invoice carries the derived values,
 *     gst_client_override records what was asked, and the reply says gst_overridden.
 *   - An unregistered consignee gets no GST whatever the treatment, and that is recorded as an override when the
 *     caller asked for GST.
 *   - An invalid rate (not 0, 5, 12 or 18) is still refused with invalid_gst_rate and consumes no number.
 *   - An idempotent replay of the same request returns the same invoice, unchanged by a later treatment change.
 *     A different request under the same key is refused idempotency_key_reused.
 *
 * Evidence class: local DB only (PGlite, single session). No hosted PostgREST behaviour.
 *
 * Usage:  node scripts/invoice_gst_from_treatment.db.test.mjs   (from the repo root)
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
const REGISTERED_GSTIN = '27ABCDE1234F1Z5'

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

/** Superuser statement (service-role equivalent). Always resets the role first. */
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

async function createUser(tag) {
  const id = uid()
  const email = `${tag}-${seq}@example.com`
  await su(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, '{}'::jsonb)`, [id, email])
  await su(`INSERT INTO public.users (id, email) VALUES ($1, $2)`, [id, email])
  return id
}

/** An approved agency, GST treatment confirmed and set to `treatment` (superuser write, guard bypassed). */
async function createAgency(ownerId, tag, treatment) {
  const id = uid()
  await su(
    `INSERT INTO public.transport_agencies (id, user_id, company_name, city, status, gstin, pan_number, contact_phone)
     VALUES ($1, $2, $3, 'Delhi', 'approved', $4, $5, '9999999999')`,
    [id, ownerId, `${tag} Transport Pvt Ltd`, `27ABCDE${1000 + seq}A1Z5`, `ABCDE${4000 + seq}Q`]
  )
  await su(
    `UPDATE public.transport_agencies SET gst_treatment = $2, gst_treatment_confirmed_at = now(), gst_treatment_confirmed_by = $3 WHERE id = $1`,
    [id, treatment, ownerId]
  )
  return id
}

/** A client agreement. gstin null = unregistered consignee. */
async function seedClient(agencyId, clientName, gstin) {
  const id = uid()
  await su(
    `INSERT INTO public.agency_client_agreements (id, agency_id, client_name, status, idempotency_key, client_gstin)
     VALUES ($1, $2, $3, 'active', $4, $5)`,
    [id, agencyId, clientName, nx('f-client'), gstin]
  )
  return id
}

const ISSUE_SQL = `SELECT public.agency_invoice_issue($1::uuid, $2::jsonb, $3::text, $4::text, $5::int, $6::boolean, $7::boolean, $8::text) AS r`
// 2.5 x 1000.50 = 2501.25 (250125 paise). Intra-state (27 to 27) unless a test says otherwise.
const LINES = JSON.stringify([{ description: 'Freight Pune to Delhi', quantity: 2.5, rate_paise: 100050 }])
const SUBTOTAL = 250125
/** Half-up intra-state CGST (or SGST) for a rate, as the server computes it: (subtotal * rate + 100) / 200. */
const halfCgst = (rate) => Math.floor((SUBTOTAL * rate + 100) / 200)

const issueAs = (userId, clientId, key, { rate = 18, reverse = false, lines = LINES, supplier = '27', place = '27' } = {}) =>
  asUser(userId, ISSUE_SQL, [clientId, lines, supplier, place, rate, reverse, false, key]).then((r) => r.rows[0].r)

const invoiceRow = (id) =>
  suOne(
    `SELECT gst_rate_pct, reverse_charge, cgst_paise, sgst_paise, igst_paise, total_paise, subtotal_paise,
            gst_treatment, gst_client_override, invoice_number
       FROM public.agency_invoices WHERE id = $1`,
    [id]
  )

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

  // One agency per treatment so each derivation is exercised on its own agency and number sequence.
  const owner = {}
  const agency = {}
  const client = {}
  for (const [key, treatment] of [
    ['rcm', 'rcm_5'],
    ['f5', 'forward_5_no_itc'],
    ['f18', 'forward_18_itc'],
  ]) {
    owner[key] = await createUser(`gstf-${key}`)
    agency[key] = await createAgency(owner[key], `Gstf ${key}`, treatment)
    client[key] = await seedClient(agency[key], `Registered ${key}`, REGISTERED_GSTIN)
  }
  const unregistered = {}
  unregistered.rcm = await seedClient(agency.rcm, 'Unregistered rcm', null)
  unregistered.f18 = await seedClient(agency.f18, 'Unregistered f18', null)

  const invoiceCount = async (agencyId) =>
    Number((await suOne(`SELECT count(*)::int AS n FROM public.agency_invoices WHERE agency_id = $1`, [agencyId])).n)

  await testCase('F1. rcm_5, registered client, honest values (5, reverse charge): derived, no override, no tax', async () => {
    const r = await issueAs(owner.rcm, client.rcm, nx('f1'), { rate: 5, reverse: true })
    expect(r.ok === true && r.gst_rate_pct === 5 && r.reverse_charge === true && r.gst_overridden === false, JSON.stringify(r))
    const row = await invoiceRow(r.invoice_id)
    expect(row.gst_rate_pct === 5 && row.reverse_charge === true, JSON.stringify(row))
    expect(Number(row.cgst_paise) === 0 && Number(row.sgst_paise) === 0 && Number(row.igst_paise) === 0, 'reverse charge carried tax')
    expect(Number(row.total_paise) === SUBTOTAL && row.gst_client_override === null, `total ${row.total_paise} override ${JSON.stringify(row.gst_client_override)}`)
  })

  await testCase('F2. forward_5_no_itc, registered client, honest values (5, no reverse): 5% CGST and SGST', async () => {
    const r = await issueAs(owner.f5, client.f5, nx('f2'), { rate: 5, reverse: false })
    expect(r.ok === true && r.gst_rate_pct === 5 && r.reverse_charge === false && r.gst_overridden === false, JSON.stringify(r))
    const row = await invoiceRow(r.invoice_id)
    expect(Number(row.cgst_paise) === halfCgst(5) && Number(row.sgst_paise) === halfCgst(5), `cgst ${row.cgst_paise} sgst ${row.sgst_paise}`)
    expect(Number(row.igst_paise) === 0 && row.gst_treatment === 'forward_5_no_itc', JSON.stringify(row))
    expect(row.gst_client_override === null, 'an honest request was recorded as an override')
  })

  await testCase('F3. forward_18_itc, registered client, honest values (18, no reverse): 18% CGST and SGST', async () => {
    const r = await issueAs(owner.f18, client.f18, nx('f3'), { rate: 18, reverse: false })
    expect(r.ok === true && r.gst_rate_pct === 18 && r.gst_overridden === false, JSON.stringify(r))
    const row = await invoiceRow(r.invoice_id)
    expect(Number(row.cgst_paise) === halfCgst(18) && Number(row.sgst_paise) === halfCgst(18), `cgst ${row.cgst_paise} sgst ${row.sgst_paise}`)
    expect(Number(row.total_paise) === SUBTOTAL + 2 * halfCgst(18), `total ${row.total_paise}`)
  })

  await testCase('F4. forged rate on rcm_5 (18, no reverse) is overridden to 5 with reverse charge, and recorded', async () => {
    const r = await issueAs(owner.rcm, client.rcm, nx('f4'), { rate: 18, reverse: false })
    expect(r.ok === true, `forged request was refused, not overridden: ${JSON.stringify(r)}`)
    expect(r.gst_rate_pct === 5 && r.reverse_charge === true && r.gst_overridden === true, JSON.stringify(r))
    const row = await invoiceRow(r.invoice_id)
    expect(row.gst_rate_pct === 5 && row.reverse_charge === true, `stored ${JSON.stringify(row)}`)
    expect(Number(row.cgst_paise) === 0 && Number(row.igst_paise) === 0 && Number(row.total_paise) === SUBTOTAL, 'forged rate produced tax')
    expect(JSON.stringify(row.gst_client_override) === JSON.stringify({ rate_pct: 18, reverse_charge: false }), `override ${JSON.stringify(row.gst_client_override)}`)
  })

  await testCase('F5. forged reverse-charge flag on forward_18_itc (5, reverse) is overridden to 18 with tax, and recorded', async () => {
    const r = await issueAs(owner.f18, client.f18, nx('f5'), { rate: 5, reverse: true })
    expect(r.ok === true && r.gst_rate_pct === 18 && r.reverse_charge === false && r.gst_overridden === true, JSON.stringify(r))
    const row = await invoiceRow(r.invoice_id)
    expect(Number(row.cgst_paise) === halfCgst(18) && row.reverse_charge === false, `stored ${JSON.stringify(row)}`)
    expect(JSON.stringify(row.gst_client_override) === JSON.stringify({ rate_pct: 5, reverse_charge: true }), `override ${JSON.stringify(row.gst_client_override)}`)
  })

  await testCase('F6. unregistered consignee on rcm_5 asked for GST (5, reverse): no GST at all, recorded as override', async () => {
    const r = await issueAs(owner.rcm, unregistered.rcm, nx('f6'), { rate: 5, reverse: true })
    expect(r.ok === true && r.gst_rate_pct === 0 && r.reverse_charge === false && r.gst_overridden === true, JSON.stringify(r))
    const row = await invoiceRow(r.invoice_id)
    expect(Number(row.cgst_paise) === 0 && Number(row.sgst_paise) === 0 && Number(row.igst_paise) === 0, 'unregistered consignee was charged GST')
    expect(Number(row.total_paise) === SUBTOTAL, `total ${row.total_paise}`)
    expect(JSON.stringify(row.gst_client_override) === JSON.stringify({ rate_pct: 5, reverse_charge: true }), `override ${JSON.stringify(row.gst_client_override)}`)
  })

  await testCase('F7. unregistered consignee on forward_18_itc with the honest zero request: no GST, no override', async () => {
    const r = await issueAs(owner.f18, unregistered.f18, nx('f7'), { rate: 0, reverse: false })
    expect(r.ok === true && r.gst_rate_pct === 0 && r.reverse_charge === false && r.gst_overridden === false, JSON.stringify(r))
    const row = await invoiceRow(r.invoice_id)
    expect(Number(row.total_paise) === SUBTOTAL && Number(row.cgst_paise) === 0 && row.gst_client_override === null, JSON.stringify(row))
  })

  await testCase('F8. an invalid rate (7) is still refused with invalid_gst_rate, and consumes no number', async () => {
    const before = Number((await suOne(`SELECT coalesce(sum(last_seq), 0)::int AS n FROM public.agency_invoice_sequences WHERE agency_id = $1`, [agency.f5])).n)
    const r = await issueAs(owner.f5, client.f5, nx('f8'), { rate: 7, reverse: false })
    expect(r.ok === false && r.error === 'invalid_gst_rate', JSON.stringify(r))
    const after = Number((await suOne(`SELECT coalesce(sum(last_seq), 0)::int AS n FROM public.agency_invoice_sequences WHERE agency_id = $1`, [agency.f5])).n)
    expect(before === after, 'a refused issue consumed a number')
  })

  await testCase('F9. a replay of a forged request returns the same invoice, and no second row is written', async () => {
    const key = nx('f9')
    const first = await issueAs(owner.rcm, client.rcm, key, { rate: 18, reverse: false })
    expect(first.ok === true && first.gst_overridden === true, JSON.stringify(first))
    const before = await invoiceCount(agency.rcm)
    const again = await issueAs(owner.rcm, client.rcm, key, { rate: 18, reverse: false })
    expect(again.ok === true && again.replay === true && again.invoice_id === first.invoice_id && again.invoice_number === first.invoice_number, JSON.stringify(again))
    expect((await invoiceCount(agency.rcm)) === before, 'a replay wrote a second invoice')
  })

  await testCase('F10. a replay is unchanged after the treatment changes; the stored invoice keeps its original values', async () => {
    const key = nx('f10')
    const first = await issueAs(owner.f5, client.f5, key, { rate: 5, reverse: false })
    expect(first.ok === true, JSON.stringify(first))
    await su(`UPDATE public.transport_agencies SET gst_treatment = 'forward_18_itc' WHERE id = $1`, [agency.f5])
    const again = await issueAs(owner.f5, client.f5, key, { rate: 5, reverse: false })
    expect(again.ok === true && again.replay === true && again.invoice_id === first.invoice_id, JSON.stringify(again))
    const row = await invoiceRow(first.invoice_id)
    expect(row.gst_treatment === 'forward_5_no_itc' && row.gst_rate_pct === 5, `stored row changed: ${JSON.stringify(row)}`)
    await su(`UPDATE public.transport_agencies SET gst_treatment = 'forward_5_no_itc' WHERE id = $1`, [agency.f5])
  })

  await testCase('F11. the same key with a different request is refused idempotency_key_reused', async () => {
    const key = nx('f11')
    const first = await issueAs(owner.f18, client.f18, key, { rate: 18, reverse: false })
    expect(first.ok === true, JSON.stringify(first))
    const other = await issueAs(owner.f18, client.f18, key, { rate: 5, reverse: true })
    expect(other.ok === false && other.error === 'idempotency_key_reused', JSON.stringify(other))
  })

  await testCase('F12. the derivation reads the agency treatment, not the caller: a rate-0 request on a registered client is overridden', async () => {
    const r = await issueAs(owner.f5, client.f5, nx('f12'), { rate: 0, reverse: false })
    expect(r.ok === true && r.gst_rate_pct === 5 && r.gst_overridden === true, JSON.stringify(r))
  })

  const failed = results.filter((r) => !r.pass)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('FATAL', error)
  process.exit(1)
})
