#!/usr/bin/env node
/**
 * MONEY-5 review: the printed freight invoice keeps the supplier name and address it was issued with
 * (supabase/migrations/20261211045000_invoice_supplier_snapshot.sql). PGlite battery.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM), calling agency_invoice_issue the way PostgREST
 * does: `SET ROLE authenticated` with `request.jwt.claims`.
 *
 * Contract under test:
 *   - agency_invoice_issue stores the agency's legal name (company_name) and its address (address, then city and
 *     pincode) on the invoice as supplier_legal_name and supplier_address.
 *   - A later change to the agency's name or address does not change an issued invoice.
 *   - An agency with no address recorded stores NULL, never an invented address.
 *   - Invoices issued before the columns existed keep NULL (no backfill); clients cannot write the columns.
 *   - Signature, SECURITY DEFINER and grants of agency_invoice_issue are unchanged.
 *
 * Evidence class: local DB only (PGlite, single session). No hosted PostgREST behaviour.
 *
 * Usage:  node scripts/invoice_supplier_snapshot.db.test.mjs   (from the repo root)
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BOOTSTRAP } from './_pgliteBootstrap.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(here, '..')
const PGLITE_BASE = join(REPO_ROOT, 'frontend', 'node_modules', '@electric-sql', 'pglite')
const MIGRATIONS_DIR = join(REPO_ROOT, 'supabase', 'migrations')
const MIGRATION_UNDER_TEST = '20261211045000_invoice_supplier_snapshot.sql'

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
const uid = () => `00000000-0000-4000-9100-${String(++seq).padStart(12, '0')}`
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

/** An approved agency with forward 18% confirmed; gstin may be null (an unregistered agency then uses rcm_5). */
async function createAgency(ownerId, tag, gstin) {
  const id = uid()
  await su(
    `INSERT INTO public.transport_agencies (id, user_id, company_name, city, status, gstin, pan_number, contact_phone)
     VALUES ($1, $2, $3, 'Pune', 'approved', $4, $5, '9999999999')`,
    [id, ownerId, `${tag} Transport Pvt Ltd`, gstin, `ABCDE${4000 + seq}Q`]
  )
  await su(
    `UPDATE public.transport_agencies SET gst_treatment = $3, gst_treatment_confirmed_at = now(), gst_treatment_confirmed_by = $2 WHERE id = $1`,
    [id, ownerId, gstin ? 'forward_18_itc' : 'rcm_5']
  )
  return id
}

async function seedClient(agencyId, gstin) {
  const id = uid()
  await su(
    `INSERT INTO public.agency_client_agreements (id, agency_id, client_name, status, idempotency_key, client_gstin)
     VALUES ($1, $2, 'Client', 'active', $3, $4)`,
    [id, agencyId, nx('s-client'), gstin]
  )
  return id
}

const ISSUE_SQL = `SELECT public.agency_invoice_issue($1::uuid, $2::jsonb, $3::text, $4::text, $5::int, $6::boolean, $7::boolean, $8::text) AS r`
const LINES = JSON.stringify([{ description: 'Freight Pune to Delhi', quantity: 1, rate_paise: 100000 }])
const issueAs = (userId, clientId, supplier, place, key, rate = 18, rc = false) =>
  asUser(userId, ISSUE_SQL, [clientId, LINES, supplier, place, rate, rc, false, key]).then((r) => r.rows[0].r)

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

  const owner = await createUser('sn')
  const agency = await createAgency(owner, 'Sn', '27ABCDE1234F1Z5')
  await su(`UPDATE public.transport_agencies SET address = '12 Ring Road', city = 'Pune', pincode = '411001' WHERE id = $1`, [agency])
  const client = await seedClient(agency, '27PQRST6789K1Z2')

  const owner2 = await createUser('sn2')
  const agency2 = await createAgency(owner2, 'Bare', null)
  await su(`UPDATE public.transport_agencies SET address = NULL, city = NULL, pincode = NULL WHERE id = $1`, [agency2])
  const client2 = await seedClient(agency2, '07PQRST6789K1Z2')

  const supplierOf = (id) =>
    suOne(`SELECT supplier_legal_name, supplier_address FROM public.agency_invoices WHERE id = $1`, [id])

  await testCase('N1. the migration under test exists', async () => {
    expect(files.includes(MIGRATION_UNDER_TEST), `${MIGRATION_UNDER_TEST} not found in supabase/migrations`)
  })

  let first
  await testCase('N2. issuing stores the agency legal name and address on the invoice', async () => {
    const r = await issueAs(owner, client, '', '', nx('n2'))
    expect(r.ok === true, JSON.stringify(r))
    first = r.invoice_id
    const s = await supplierOf(first)
    expect(s.supplier_legal_name === 'Sn Transport Pvt Ltd', JSON.stringify(s))
    expect(s.supplier_address === '12 Ring Road, Pune 411001', JSON.stringify(s))
  })

  await testCase('N3. a later change to the agency name or address leaves the issued invoice as it was', async () => {
    await su(
      `UPDATE public.transport_agencies SET company_name = 'Renamed Logistics', address = '9 New Street', city = 'Mumbai', pincode = '400001' WHERE id = $1`,
      [agency]
    )
    const s = await supplierOf(first)
    expect(s.supplier_legal_name === 'Sn Transport Pvt Ltd' && s.supplier_address === '12 Ring Road, Pune 411001', JSON.stringify(s))
    const r = await issueAs(owner, client, '', '', nx('n3'))
    expect(r.ok === true, JSON.stringify(r))
    const s2 = await supplierOf(r.invoice_id)
    expect(s2.supplier_legal_name === 'Renamed Logistics' && s2.supplier_address === '9 New Street, Mumbai 400001', JSON.stringify(s2))
  })

  await testCase('N4. an agency with no address stores NULL, not an invented one', async () => {
    const r = await issueAs(owner2, client2, '27', '', nx('n4'), 5, true)
    expect(r.ok === true, JSON.stringify(r))
    const s = await supplierOf(r.invoice_id)
    expect(s.supplier_legal_name === 'Bare Transport Pvt Ltd' && s.supplier_address === null, JSON.stringify(s))
  })

  await testCase('N5. the new columns are nullable with no default (old invoices are not backfilled)', async () => {
    const cols = (
      await su(
        `SELECT column_name, is_nullable, column_default FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'agency_invoices'
            AND column_name IN ('supplier_legal_name', 'supplier_address') ORDER BY column_name`
      )
    ).rows
    expect(cols.length === 2 && cols.every((c) => c.is_nullable === 'YES' && c.column_default === null), JSON.stringify(cols))
  })

  await testCase('N6. a signed-in client cannot rewrite the stored supplier name', async () => {
    const msg = await raisedWith(() =>
      asUser(owner, `UPDATE public.agency_invoices SET supplier_legal_name = 'Other' WHERE id = $1`, [first])
    )
    expect(msg && /permission denied/.test(msg), String(msg))
  })

  await testCase('N7. signature, SECURITY DEFINER and grants of agency_invoice_issue are unchanged', async () => {
    const f = await suOne(
      `SELECT p.prosecdef, pg_get_function_identity_arguments(p.oid) AS args, p.proconfig,
              has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
              has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = 'agency_invoice_issue'`
    )
    expect(f.prosecdef === true && f.auth_exec === true && f.anon_exec === false, JSON.stringify(f))
    expect(/p_consignment_id uuid/.test(f.args), f.args)
    expect(JSON.stringify(f.proconfig).includes('search_path=public, pg_temp'), JSON.stringify(f.proconfig))
  })

  const failed = results.filter((r) => !r.pass)
  console.log(`\n${results.length - failed.length}/${results.length} cases passed`)
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('FATAL', error)
  process.exit(1)
})
