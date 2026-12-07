#!/usr/bin/env node
/**
 * MONEY-2: the supplier state and the place of supply of a freight invoice follow the GSTINs
 * (supabase/migrations/20261211041000_invoice_state_from_gstin.sql). PGlite battery.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM), calling agency_invoice_issue the way PostgREST
 * does: `SET ROLE authenticated` with `request.jwt.claims`.
 *
 * Contract under test:
 *   - Supplier state: when the agency has a GSTIN, its first two digits. A blank p_supplier_state is filled from it;
 *     a different code is refused with supplier_state_mismatch (expected_state names the GSTIN state). With no
 *     agency GSTIN the typed code is used as before.
 *   - Place of supply (GTA, registered recipient): the first two digits of the client's GSTIN. Blank is filled; a
 *     different code is refused with place_of_supply_mismatch. With no client GSTIN (unregistered recipient) the
 *     typed code is used as before.
 *   - The derived codes decide the tax type: same state CGST+SGST, different states IGST.
 *   - A refused issue writes no invoice and uses no number. A replay of the same request still replays.
 *
 * Evidence class: local DB only (PGlite, single session). No hosted PostgREST behaviour.
 *
 * Usage:  node scripts/invoice_state_from_gstin.db.test.mjs   (from the repo root)
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BOOTSTRAP } from './_pgliteBootstrap.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(here, '..')
const PGLITE_BASE = join(REPO_ROOT, 'frontend', 'node_modules', '@electric-sql', 'pglite')
const MIGRATIONS_DIR = join(REPO_ROOT, 'supabase', 'migrations')
const MIGRATION_UNDER_TEST = '20261211041000_invoice_state_from_gstin.sql'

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

  // Agency registered in Maharashtra (27); clients registered in Maharashtra (27) and Delhi (07); one unregistered.
  const owner = await createUser('st')
  const agency = await createAgency(owner, 'St', '27ABCDE1234F1Z5')
  const clientMh = await seedClient(agency, '27PQRST6789K1Z2')
  const clientDl = await seedClient(agency, '07PQRST6789K1Z2')
  const clientUnreg = await seedClient(agency, null)
  // Agency with no GSTIN (reverse charge only).
  const owner2 = await createUser('st2')
  const agency2 = await createAgency(owner2, 'St2', null)
  const client2 = await seedClient(agency2, '07PQRST6789K1Z2')

  const row = (id) =>
    suOne(`SELECT supplier_state_code, place_of_supply_state_code, cgst_paise, sgst_paise, igst_paise FROM public.agency_invoices WHERE id = $1`, [id])
  const counts = async (agencyId) => ({
    invoices: Number((await suOne(`SELECT count(*)::int AS n FROM public.agency_invoices WHERE agency_id = $1`, [agencyId])).n),
    seq: Number((await suOne(`SELECT coalesce(max(last_seq), 0)::int AS n FROM public.agency_invoice_sequences WHERE agency_id = $1`, [agencyId])).n),
  })

  await testCase('S1. the migration under test exists', async () => {
    expect(files.includes(MIGRATION_UNDER_TEST), `${MIGRATION_UNDER_TEST} not found in supabase/migrations`)
  })

  await testCase('S2. blank codes are filled from the GSTINs: same state charges CGST + SGST', async () => {
    const r = await issueAs(owner, clientMh, '', '', nx('s2'))
    expect(r.ok === true, JSON.stringify(r))
    const inv = await row(r.invoice_id)
    expect(inv.supplier_state_code === '27' && inv.place_of_supply_state_code === '27', JSON.stringify(inv))
    expect(Number(inv.cgst_paise) === 9000 && Number(inv.sgst_paise) === 9000 && Number(inv.igst_paise) === 0, JSON.stringify(inv))
  })

  await testCase('S3. the place of supply is the registered recipient state: Delhi client gets IGST', async () => {
    const r = await issueAs(owner, clientDl, '', '', nx('s3'))
    expect(r.ok === true, JSON.stringify(r))
    const inv = await row(r.invoice_id)
    expect(inv.supplier_state_code === '27' && inv.place_of_supply_state_code === '07', JSON.stringify(inv))
    expect(Number(inv.igst_paise) === 18000 && Number(inv.cgst_paise) === 0, JSON.stringify(inv))
  })

  await testCase('S4. matching typed codes are accepted', async () => {
    const r = await issueAs(owner, clientDl, '27', '07', nx('s4'))
    expect(r.ok === true, JSON.stringify(r))
  })

  await testCase('S5. a supplier state that differs from the agency GSTIN is refused; nothing written, no number used', async () => {
    const before = await counts(agency)
    const r = await issueAs(owner, clientDl, '07', '07', nx('s5'))
    expect(r.ok === false && r.error === 'supplier_state_mismatch' && r.expected_state === '27', JSON.stringify(r))
    const after = await counts(agency)
    expect(after.invoices === before.invoices && after.seq === before.seq, `${JSON.stringify(before)} -> ${JSON.stringify(after)}`)
  })

  await testCase('S6. a place of supply that differs from the client GSTIN is refused (typo would flip IGST to CGST+SGST)', async () => {
    const before = await counts(agency)
    const r = await issueAs(owner, clientDl, '27', '27', nx('s6'))
    expect(r.ok === false && r.error === 'place_of_supply_mismatch' && r.expected_state === '07', JSON.stringify(r))
    const after = await counts(agency)
    expect(after.invoices === before.invoices && after.seq === before.seq, `${JSON.stringify(before)} -> ${JSON.stringify(after)}`)
  })

  await testCase('S7. unregistered recipient: the typed place of supply is kept, and a blank one is refused', async () => {
    const ok = await issueAs(owner, clientUnreg, '', '29', nx('s7'), 0)
    expect(ok.ok === true, JSON.stringify(ok))
    const inv = await row(ok.invoice_id)
    expect(inv.supplier_state_code === '27' && inv.place_of_supply_state_code === '29', JSON.stringify(inv))
    const blank = await issueAs(owner, clientUnreg, '27', '', nx('s7b'), 0)
    expect(blank.ok === false && blank.error === 'invalid_state_code', JSON.stringify(blank))
  })

  await testCase('S8. agency with no GSTIN: the typed supplier state is kept; place of supply still follows the client', async () => {
    const r = await issueAs(owner2, client2, '29', '', nx('s8'), 5, true)
    expect(r.ok === true, JSON.stringify(r))
    const inv = await row(r.invoice_id)
    expect(inv.supplier_state_code === '29' && inv.place_of_supply_state_code === '07', JSON.stringify(inv))
    const blank = await issueAs(owner2, client2, '', '07', nx('s8b'), 5, true)
    expect(blank.ok === false && blank.error === 'invalid_state_code', JSON.stringify(blank))
  })

  await testCase('S9. a replay of an accepted request with blank codes is answered as a replay', async () => {
    const key = nx('s9')
    const first = await issueAs(owner, clientMh, '', '', key)
    const again = await issueAs(owner, clientMh, '', '', key)
    expect(first.ok === true && again.ok === true && again.replay === true && again.invoice_id === first.invoice_id, JSON.stringify(again))
  })

  await testCase('S10. signature, SECURITY DEFINER and grants are unchanged', async () => {
    const f = await suOne(
      `SELECT p.prosecdef, pg_get_function_identity_arguments(p.oid) AS args,
              has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
              has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = 'agency_invoice_issue'`
    )
    expect(f.prosecdef === true && f.auth_exec === true && f.anon_exec === false, JSON.stringify(f))
    expect(/p_consignment_id uuid/.test(f.args), f.args)
  })

  const failed = results.filter((r) => !r.pass)
  console.log(`\n${results.length - failed.length}/${results.length} cases passed`)
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('FATAL', error)
  process.exit(1)
})
