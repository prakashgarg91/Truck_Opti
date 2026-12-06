#!/usr/bin/env node
/**
 * Issue #71: GTA GST treatment, confirmed once per agency before an invoice is finalised. PGlite battery.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the full supabase/migrations chain
 * (including 20261205010000_agency_gst_treatment.sql) and calls the RPCs the way PostgREST does:
 * `SET ROLE authenticated` with `request.jwt.claims`.
 *
 * Contract under test:
 *   - An unconfirmed agency is refused with gst_treatment_not_confirmed; the refusal writes no invoice and
 *     consumes no invoice number, so the first invoice after confirmation is number 000001.
 *   - agency_gst_treatment_confirm: owner and finance scope may confirm; dispatcher and viewer are refused by scope;
 *     another agency's owner only confirms their own agency; bad treatment and bad SAC are typed refusals.
 *   - A confirmation is stamped with the user and the time, and a re-confirmation re-stamps.
 *   - No client role can write the confirmation columns directly (the row guard refuses), and the CHECK
 *     constraint refuses an unknown treatment even for the table owner.
 *   - An invoice issued after confirmation carries the supplier GSTIN, SAC and treatment that applied at issue.
 *   - agency_gst_treatment_read returns the treatment and GSTIN to owner and finance, and refuses viewer.
 *
 * Drafts: the server stores no draft. The form is prepared on the client and nothing is written until the issue
 * command runs, so a draft needs no confirmation. Test G2 covers the refused issue that leaves nothing behind.
 *
 * Evidence class: local DB only (PGlite, single session). No hosted PostgREST behaviour.
 *
 * Usage:  node scripts/agency_gst_treatment.db.test.mjs   (from the repo root)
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

async function createAgency(ownerId, tag) {
  const id = uid()
  await su(
    `INSERT INTO public.transport_agencies (id, user_id, company_name, city, status, gstin, pan_number, contact_phone)
     VALUES ($1, $2, $3, 'Delhi', 'approved', $4, $5, '9999999999')`,
    [id, ownerId, `${tag} Transport Pvt Ltd`, `07ABCDE${1000 + seq}A1Z5`, `ABCDE${4000 + seq}Q`]
  )
  return id
}

async function seedStaff(agencyId, tag, scope) {
  const userId = await createUser(tag)
  await su(
    `INSERT INTO public.agency_memberships (id, agency_id, user_id, scope, status, revoked_at)
     VALUES ($1, $2, $3, $4, 'active', NULL)`,
    [uid(), agencyId, userId, scope]
  )
  return userId
}

/** A registered consignee (client GSTIN recorded). The server derives the GST treatment from it (20261206010000). */
async function seedClient(agencyId, clientName, clientGstin = '27ABCDE1234F1Z5') {
  const id = uid()
  await su(
    `INSERT INTO public.agency_client_agreements (id, agency_id, client_name, status, idempotency_key, client_gstin)
     VALUES ($1, $2, $3, 'active', $4, $5)`,
    [id, agencyId, clientName, nx('gst-client'), clientGstin]
  )
  return id
}

const ISSUE_SQL = `SELECT public.agency_invoice_issue($1::uuid, $2::jsonb, $3::text, $4::text, $5::int, $6::boolean, $7::boolean, $8::text) AS r`
const LINES = JSON.stringify([{ description: 'Freight Pune to Delhi', quantity: 2.5, rate_paise: 100050 }])
const issueAs = (userId, clientId, key, rate = 5, reverse = true) =>
  asUser(userId, ISSUE_SQL, [clientId, LINES, '27', '07', rate, reverse, false, key]).then((r) => r.rows[0].r)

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

  const ownerA = await createUser('gst-owner-a')
  const agencyA = await createAgency(ownerA, 'Gst A')
  const clientA = await seedClient(agencyA, 'Acme Freight')
  const dispatcherA = await seedStaff(agencyA, 'gst-disp-a', 'dispatcher')
  const viewerA = await seedStaff(agencyA, 'gst-view-a', 'viewer')
  const financeA = await seedStaff(agencyA, 'gst-fin-a', 'finance')
  const ownerB = await createUser('gst-owner-b')
  const agencyB = await createAgency(ownerB, 'Gst B')

  const gstOf = (agencyId) =>
    suOne(`SELECT gst_treatment, sac_code, gst_treatment_confirmed_at, gst_treatment_confirmed_by FROM public.transport_agencies WHERE id = $1`, [agencyId])
  const invoiceCount = async (agencyId) =>
    Number((await suOne(`SELECT count(*)::int AS n FROM public.agency_invoices WHERE agency_id = $1`, [agencyId])).n)
  const sequenceRows = async (agencyId) =>
    Number((await suOne(`SELECT count(*)::int AS n FROM public.agency_invoice_sequences WHERE agency_id = $1`, [agencyId])).n)

  await testCase('G1. a new agency reads the default treatment, SAC 9965 and not confirmed', async () => {
    const r = (await asUser(ownerA, `SELECT public.agency_gst_treatment_read() AS r`)).rows[0].r
    expect(r.ok === true && r.gst_treatment === 'rcm_5' && r.sac_code === '9965' && r.confirmed === false, JSON.stringify(r))
    expect(r.gstin && r.legal_name, 'GSTIN and legal name must be returned')
  })

  await testCase('G2. an unconfirmed agency is refused: no invoice row, no sequence consumed', async () => {
    const r = await issueAs(ownerA, clientA, nx('gst-k'))
    expect(r.ok === false && r.error === 'gst_treatment_not_confirmed', JSON.stringify(r))
    expect((await invoiceCount(agencyA)) === 0, 'a refused issue wrote an invoice')
    expect((await sequenceRows(agencyA)) === 0, 'a refused issue consumed an invoice number')
  })

  await testCase('G3. dispatcher and viewer cannot confirm or read: refused by scope', async () => {
    for (const who of [dispatcherA, viewerA]) {
      await expectRaises(asUser(who, `SELECT public.agency_gst_treatment_confirm('rcm_5', '9965')`), 'Your access scope does not allow this action.')
    }
    await expectRaises(asUser(viewerA, `SELECT public.agency_gst_treatment_read()`), 'Your access scope does not allow this action.')
    expect((await gstOf(agencyA)).gst_treatment_confirmed_at === null, 'a refused confirmation was stored')
  })

  await testCase('G4. another agency owner confirms only their own agency', async () => {
    const r = (await asUser(ownerB, `SELECT public.agency_gst_treatment_confirm('forward_18_itc', '9965') AS r`)).rows[0].r
    expect(r.ok === true && r.gst_treatment === 'forward_18_itc', JSON.stringify(r))
    expect((await gstOf(agencyA)).gst_treatment_confirmed_at === null, 'agency A was confirmed by agency B')
    expect((await gstOf(agencyB)).gst_treatment_confirmed_at !== null, 'agency B was not confirmed')
  })

  await testCase('G5. bad treatment and bad SAC are typed refusals and write nothing', async () => {
    const before = await gstOf(agencyA)
    const bad = (await asUser(ownerA, `SELECT public.agency_gst_treatment_confirm('rcm_12', '9965') AS r`)).rows[0].r
    expect(bad.ok === false && bad.error === 'invalid_treatment', JSON.stringify(bad))
    const badSac = (await asUser(ownerA, `SELECT public.agency_gst_treatment_confirm('rcm_5', '99') AS r`)).rows[0].r
    expect(badSac.ok === false && badSac.error === 'invalid_sac_code', JSON.stringify(badSac))
    const after = await gstOf(agencyA)
    expect(after.gst_treatment === before.gst_treatment && after.gst_treatment_confirmed_at === null, 'a refused call changed the row')
  })

  await testCase('G6. the owner confirms and the acknowledgement is stamped with the user and the time', async () => {
    const r = (await asUser(ownerA, `SELECT public.agency_gst_treatment_confirm('forward_5_no_itc', '996511') AS r`)).rows[0].r
    expect(r.ok === true && r.gst_treatment === 'forward_5_no_itc' && r.sac_code === '996511', JSON.stringify(r))
    const row = await gstOf(agencyA)
    expect(row.gst_treatment_confirmed_at !== null, 'no confirmed_at')
    expect(row.gst_treatment_confirmed_by === ownerA, `confirmed_by is ${row.gst_treatment_confirmed_by}, not the owner`)
  })

  await testCase('G7. finance re-confirms with the default and the re-stamp names finance', async () => {
    const first = (await gstOf(agencyA)).gst_treatment_confirmed_at
    await new Promise((resolveWait) => setTimeout(resolveWait, 50))
    const r = (await asUser(financeA, `SELECT public.agency_gst_treatment_confirm('rcm_5', '9965') AS r`)).rows[0].r
    expect(r.ok === true && r.gst_treatment === 'rcm_5' && r.sac_code === '9965', JSON.stringify(r))
    const row = await gstOf(agencyA)
    expect(row.gst_treatment_confirmed_by === financeA, 'finance confirmation not stamped with finance')
    expect(new Date(row.gst_treatment_confirmed_at).getTime() > new Date(first).getTime(), 're-confirmation did not re-stamp the time')
  })

  await testCase('G8. the owner cannot write the confirmation columns directly (row guard refuses)', async () => {
    const before = await gstOf(agencyA)
    for (const sql of [
      `UPDATE public.transport_agencies SET gst_treatment_confirmed_at = NULL WHERE id = $1`,
      `UPDATE public.transport_agencies SET gst_treatment = 'forward_18_itc' WHERE id = $1`,
      `UPDATE public.transport_agencies SET sac_code = '1' WHERE id = $1`,
    ]) {
      let refused = false
      try {
        await asUser(ownerA, sql, [agencyA])
      } catch {
        refused = true
      }
      expect(refused, `the owner changed a GST column directly: ${sql}`)
    }
    const after = await gstOf(agencyA)
    expect(after.gst_treatment === before.gst_treatment && after.sac_code === before.sac_code, 'a direct write changed the treatment')
    expect(String(after.gst_treatment_confirmed_at) === String(before.gst_treatment_confirmed_at), 'a direct write changed the confirmation time')
  })

  await testCase('G9. the CHECK constraint refuses an unknown treatment even for the table owner', async () => {
    await expectRaises(
      su(`UPDATE public.transport_agencies SET gst_treatment = 'rcm_12' WHERE id = $1`, [agencyA]),
      'transport_agencies_gst_treatment_chk'
    )
  })

  await testCase('G10. after confirmation the issue succeeds, number 000001, and the treatment is stamped', async () => {
    const r = await issueAs(ownerA, clientA, 'gst-k-issue-1')
    expect(r.ok === true && /\/000001$/.test(r.invoice_number), `issue refused or numbered oddly: ${JSON.stringify(r)}`)
    const inv = await suOne(
      `SELECT supplier_gstin, sac_code, gst_treatment, reverse_charge, igst_paise, cgst_paise, sgst_paise, total_paise
         FROM public.agency_invoices WHERE id = $1`,
      [r.invoice_id]
    )
    const agency = await suOne(`SELECT gstin FROM public.transport_agencies WHERE id = $1`, [agencyA])
    expect(inv.supplier_gstin === agency.gstin, `supplier GSTIN not stamped: ${inv.supplier_gstin}`)
    expect(inv.sac_code === '9965' && inv.gst_treatment === 'rcm_5', `treatment not stamped: ${JSON.stringify(inv)}`)
    expect(inv.reverse_charge === true && Number(inv.igst_paise) === 0 && Number(inv.cgst_paise) === 0, 'reverse charge must carry no tax')
    expect(Number(inv.total_paise) === 250125, `subtotal 2.5 x 1000.50 should total 2501.25, got ${inv.total_paise}`)
  })

  await testCase('G11. a replay of the same issue is answered as a replay', async () => {
    const key = 'gst-k-replay'
    const first = await issueAs(ownerA, clientA, key)
    expect(first.ok === true, JSON.stringify(first))
    const again = await issueAs(ownerA, clientA, key)
    expect(again.ok === true && again.replay === true && again.invoice_id === first.invoice_id, JSON.stringify(again))
  })

  await testCase('G12. the read returns the stamped treatment to finance and the owner', async () => {
    for (const who of [ownerA, financeA]) {
      const r = (await asUser(who, `SELECT public.agency_gst_treatment_read() AS r`)).rows[0].r
      expect(r.ok === true && r.confirmed === true && r.gst_treatment === 'rcm_5', JSON.stringify(r))
    }
  })

  await testCase('G13. MONEY-5: the read also returns the stored business address for the printed invoice', async () => {
    await su(`UPDATE public.transport_agencies SET address = '12 Ring Road', city = 'Pune', pincode = '411001' WHERE id = $1`, [agencyA])
    const r = (await asUser(financeA, `SELECT public.agency_gst_treatment_read() AS r`)).rows[0].r
    expect(r.ok === true && r.address === '12 Ring Road' && r.city === 'Pune' && r.pincode === '411001', JSON.stringify(r))
    const b = (await asUser(ownerB, `SELECT public.agency_gst_treatment_read() AS r`)).rows[0].r
    expect(b.ok === true && b.address === null && b.pincode === null, `agency B must not see A's address: ${JSON.stringify(b)}`)
  })

  // MONEY-3: an agency with no GSTIN may not collect GST (s.32 CGST Act). Forward charge is refused on confirm and on
  // issue; reverse charge (the client pays the tax) stays open to it.
  const ownerC = await createUser('gst-owner-c')
  const agencyC = await createAgency(ownerC, 'Gst C')
  await su(`UPDATE public.transport_agencies SET gstin = NULL WHERE id = $1`, [agencyC])
  const clientC = await seedClient(agencyC, 'Unreg Agency Client')

  await testCase('G14. MONEY-3: an agency with no GSTIN cannot confirm a forward-charge treatment', async () => {
    for (const treatment of ['forward_5_no_itc', 'forward_18_itc']) {
      const r = (await asUser(ownerC, `SELECT public.agency_gst_treatment_confirm($1, '9965') AS r`, [treatment])).rows[0].r
      expect(r.ok === false && r.error === 'gstin_required_for_forward_charge', `${treatment}: ${JSON.stringify(r)}`)
    }
    const g = await gstOf(agencyC)
    expect(g.gst_treatment_confirmed_at === null, `a refused confirm must not stamp: ${JSON.stringify(g)}`)
    await su(`UPDATE public.transport_agencies SET gstin = '   ' WHERE id = $1`, [agencyC])
    const blank = (await asUser(ownerC, `SELECT public.agency_gst_treatment_confirm('forward_18_itc', '9965') AS r`)).rows[0].r
    expect(blank.ok === false && blank.error === 'gstin_required_for_forward_charge', `blank GSTIN: ${JSON.stringify(blank)}`)
    await su(`UPDATE public.transport_agencies SET gstin = NULL WHERE id = $1`, [agencyC])
  })

  await testCase('G15. MONEY-3: reverse charge is still confirmed by an agency with no GSTIN', async () => {
    const r = (await asUser(ownerC, `SELECT public.agency_gst_treatment_confirm('rcm_5', '9965') AS r`)).rows[0].r
    expect(r.ok === true && r.gst_treatment === 'rcm_5', JSON.stringify(r))
  })

  await testCase('G16. MONEY-3: a forward-charge invoice from an agency with no GSTIN is refused before a number is used', async () => {
    // A forward treatment confirmed earlier (or a GSTIN removed after confirming) must not reach an invoice.
    await su(`UPDATE public.transport_agencies SET gst_treatment = 'forward_18_itc' WHERE id = $1`, [agencyC])
    const before = await invoiceCount(agencyC)
    const r = await issueAs(ownerC, clientC, 'gst-k-unreg-fwd', 18, false)
    expect(r.ok === false && r.error === 'gstin_required_for_forward_charge', JSON.stringify(r))
    expect((await invoiceCount(agencyC)) === before, 'no invoice row may be written')
    expect((await sequenceRows(agencyC)) === 0, 'no invoice number may be consumed')
  })

  await testCase('G17. MONEY-3: with reverse charge the same agency issues, and no tax is charged', async () => {
    await su(`UPDATE public.transport_agencies SET gst_treatment = 'rcm_5' WHERE id = $1`, [agencyC])
    const r = await issueAs(ownerC, clientC, 'gst-k-unreg-rcm', 5, true)
    expect(r.ok === true, JSON.stringify(r))
    const inv = await suOne(`SELECT supplier_gstin, cgst_paise, sgst_paise, igst_paise FROM public.agency_invoices WHERE id = $1`, [r.invoice_id])
    expect(inv.supplier_gstin === null && Number(inv.cgst_paise) + Number(inv.sgst_paise) + Number(inv.igst_paise) === 0, JSON.stringify(inv))
  })

  const failed = results.filter((r) => !r.pass)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('FATAL', error)
  process.exit(1)
})
