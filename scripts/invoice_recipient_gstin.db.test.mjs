#!/usr/bin/env node
/**
 * Issue #92: the client's GSTIN is stored on each freight invoice at issue (agency_invoices.recipient_gstin,
 * supabase/migrations/20261209010000_invoice_recipient_gstin.sql). PGlite battery.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the full supabase/migrations chain
 * and calls agency_invoice_issue / agency_client_agreement_update the way PostgREST does: `SET ROLE authenticated`
 * with `request.jwt.claims`.
 *
 * Contract under test:
 *   - The column is nullable, has no default and accepts only a well-formed GSTIN (the client_gstin CHECK).
 *   - Issuing for a registered client stores the client's GSTIN as it stood at issue.
 *   - Editing or clearing the client's GSTIN afterwards (through the finance command) leaves the issued invoice's
 *     recipient_gstin unchanged; an invoice issued after the edit carries the new value.
 *   - An unregistered consignee's invoice has no recipient_gstin.
 *   - Drafts are never stored by the server: a refused issue writes no row, so there is nothing to carry a GSTIN.
 *   - An idempotent replay after a client edit returns the same invoice with its original recipient_gstin.
 *   - A signed-in user cannot write recipient_gstin directly (agency_invoices is SELECT-only for authenticated).
 *   - recipient_gstin_recorded marks an invoice issued with the snapshot: true for every invoice the issue command
 *     writes (registered or not), false for a row written before the migration (the column default), so readers
 *     can tell "unregistered at issue" (recorded, NULL) from "issued before the snapshot" (not recorded, NULL).
 *   - Both columns are frozen after issue by agency_invoice_guard_frozen, even for a superuser write.
 *
 * Evidence class: local DB only (PGlite, single session). No hosted PostgREST behaviour.
 *
 * Usage:  node scripts/invoice_recipient_gstin.db.test.mjs   (from the repo root)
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
const GSTIN_A = '27ABCDE1234F1Z5'
const GSTIN_B = '27PQRST6789K1Z2'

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
    [id, ownerId, `${tag} Transport Pvt Ltd`, `07ABCDE${1000 + seq}A1Z5`, `ABCDE${4000 + seq}Q`]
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
const UPDATE_CLIENT_SQL = `SELECT public.agency_client_agreement_update($1::uuid, $2::int, $3::jsonb) AS r`
const LINES = JSON.stringify([{ description: 'Freight Pune to Delhi', quantity: 2.5, rate_paise: 100050 }])

const issueAs = (userId, clientId, key, { rate = 5, reverse = true, lines = LINES } = {}) =>
  asUser(userId, ISSUE_SQL, [clientId, lines, '27', '27', rate, reverse, false, key]).then((r) => r.rows[0].r)

const recipientGstin = async (invoiceId) =>
  (await suOne(`SELECT recipient_gstin FROM public.agency_invoices WHERE id = $1`, [invoiceId])).recipient_gstin

const snapshotOf = (invoiceId) =>
  suOne(`SELECT recipient_gstin, recipient_gstin_recorded FROM public.agency_invoices WHERE id = $1`, [invoiceId])

/** A row as it stood before 20261209010000: written directly (superuser), without either snapshot column. */
const OLD_ROW_INSERT = `INSERT INTO public.agency_invoices
  (id, agency_id, client_id, invoice_number, status, supplier_state_code, place_of_supply_state_code,
   gst_rate_pct, reverse_charge, subtotal_paise, cgst_paise, sgst_paise, igst_paise, round_off_paise,
   total_paise, paid_paise, version, idempotency_key)
VALUES ($1, $2, $3, $4, 'issued', '27', '27', 5, true, 100000, 0, 0, 0, 0, 100000, 0, 1, $5)`

async function seedOldRow(agencyId, clientId) {
  const id = uid()
  await su(OLD_ROW_INSERT, [id, agencyId, clientId, nx('INV/OLD'), nx('old-inv')])
  return id
}

/** True when the statement raised; the first line of the error is returned for matching. */
async function raisedWith(fn) {
  try {
    await fn()
    return null
  } catch (error) {
    return firstLine(error)
  }
}

/** Edit the client's GSTIN through the finance command, as the clients page does. */
async function setClientGstin(userId, clientId, gstin) {
  const { version } = await suOne(`SELECT version FROM public.agency_client_agreements WHERE id = $1`, [clientId])
  const r = (await asUser(userId, UPDATE_CLIENT_SQL, [clientId, version, JSON.stringify({ client_gstin: gstin ?? '' })])).rows[0].r
  expect(r.ok === true, `client update refused: ${JSON.stringify(r)}`)
  const now = (await suOne(`SELECT client_gstin FROM public.agency_client_agreements WHERE id = $1`, [clientId])).client_gstin
  expect(now === gstin, `client GSTIN is ${now}, want ${gstin}`)
}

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

  const owner = await createUser('rg')
  const agency = await createAgency(owner, 'Rg', 'rcm_5')
  const registered = await seedClient(agency, 'Registered client', GSTIN_A)
  const unregistered = await seedClient(agency, 'Unregistered client', null)

  const invoiceCount = async () =>
    Number((await suOne(`SELECT count(*)::int AS n FROM public.agency_invoices WHERE agency_id = $1`, [agency])).n)

  await testCase('R1. recipient_gstin is a nullable text column with no default', async () => {
    const col = await suOne(
      `SELECT data_type, is_nullable, column_default FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'agency_invoices' AND column_name = 'recipient_gstin'`
    )
    expect(col, 'agency_invoices.recipient_gstin does not exist')
    expect(col.data_type === 'text' && col.is_nullable === 'YES' && col.column_default === null, JSON.stringify(col))
  })

  let first
  await testCase('R2. issuing for a registered client stores the client GSTIN on the invoice', async () => {
    first = await issueAs(owner, registered, nx('r2'))
    expect(first.ok === true, JSON.stringify(first))
    const g = await recipientGstin(first.invoice_id)
    expect(g === GSTIN_A, `recipient_gstin ${g}, want ${GSTIN_A}`)
  })

  await testCase('R3. editing the client GSTIN after issue leaves the issued invoice unchanged; a new invoice gets the new value', async () => {
    expect(first && first.ok, 'R2 did not issue an invoice')
    await setClientGstin(owner, registered, GSTIN_B)
    const g = await recipientGstin(first.invoice_id)
    expect(g === GSTIN_A, `issued invoice now carries ${g}, want ${GSTIN_A}`)
    const second = await issueAs(owner, registered, nx('r3'))
    expect(second.ok === true, JSON.stringify(second))
    const g2 = await recipientGstin(second.invoice_id)
    expect(g2 === GSTIN_B, `new invoice carries ${g2}, want ${GSTIN_B}`)
  })

  await testCase('R4. clearing the client GSTIN after issue leaves the issued invoice GSTIN in place', async () => {
    const r = await issueAs(owner, registered, nx('r4'))
    expect(r.ok === true, JSON.stringify(r))
    await setClientGstin(owner, registered, null)
    const g = await recipientGstin(r.invoice_id)
    expect(g === GSTIN_B, `issued invoice now carries ${g}, want ${GSTIN_B}`)
    await setClientGstin(owner, registered, GSTIN_A)
  })

  await testCase('R5. an unregistered consignee invoice has no recipient_gstin', async () => {
    const r = await issueAs(owner, unregistered, nx('r5'), { rate: 0, reverse: false })
    expect(r.ok === true, JSON.stringify(r))
    const g = await recipientGstin(r.invoice_id)
    expect(g === null, `recipient_gstin ${g}, want null`)
  })

  await testCase('R6. a draft is never stored: a refused issue writes no invoice row, so no GSTIN is recorded', async () => {
    const before = await invoiceCount()
    const r = await issueAs(owner, registered, nx('r6'), { lines: JSON.stringify([]) })
    expect(r.ok === false && r.error === 'no_lines', JSON.stringify(r))
    expect((await invoiceCount()) === before, 'a refused issue wrote a row')
  })

  await testCase('R7. a replay after a client GSTIN edit returns the same invoice with its original recipient_gstin', async () => {
    const key = nx('r7')
    const r = await issueAs(owner, registered, key)
    expect(r.ok === true, JSON.stringify(r))
    await setClientGstin(owner, registered, GSTIN_B)
    const again = await issueAs(owner, registered, key)
    expect(again.ok === true && again.replay === true && again.invoice_id === r.invoice_id, JSON.stringify(again))
    const g = await recipientGstin(r.invoice_id)
    expect(g === GSTIN_A, `replayed invoice carries ${g}, want ${GSTIN_A}`)
  })

  await testCase('R8. a signed-in user cannot write recipient_gstin directly', async () => {
    let refused = false
    try {
      await asUser(owner, `UPDATE public.agency_invoices SET recipient_gstin = $2 WHERE id = $1`, [first.invoice_id, GSTIN_B])
    } catch (error) {
      refused = /permission denied/i.test(firstLine(error))
    }
    expect(refused, 'a direct UPDATE by an authenticated user was not refused')
    expect((await recipientGstin(first.invoice_id)) === GSTIN_A, 'the stored GSTIN changed')
  })

  await testCase('R9. the column accepts only a well-formed GSTIN (same CHECK as client_gstin)', async () => {
    // Checked on a raw insert: an UPDATE of an issued invoice is refused earlier by the freeze guard (R14).
    const e = await raisedWith(() =>
      su(
        `INSERT INTO public.agency_invoices
           (id, agency_id, client_id, invoice_number, status, supplier_state_code, place_of_supply_state_code,
            gst_rate_pct, reverse_charge, subtotal_paise, cgst_paise, sgst_paise, igst_paise, round_off_paise,
            total_paise, paid_paise, version, idempotency_key, recipient_gstin, recipient_gstin_recorded)
         VALUES ($1, $2, $3, $4, 'issued', '27', '27', 5, true, 100000, 0, 0, 0, 0, 100000, 0, 1, $5, 'NOT-A-GSTIN', true)`,
        [uid(), agency, registered, nx('INV/BAD'), nx('bad-inv')]
      )
    )
    expect(e && /check constraint/i.test(e), `a malformed GSTIN was accepted (${e})`)
  })

  await testCase('R10. recipient_gstin_recorded is a NOT NULL boolean defaulting to false', async () => {
    const col = await suOne(
      `SELECT data_type, is_nullable, column_default FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'agency_invoices' AND column_name = 'recipient_gstin_recorded'`
    )
    expect(col, 'agency_invoices.recipient_gstin_recorded does not exist')
    expect(col.data_type === 'boolean' && col.is_nullable === 'NO' && col.column_default === 'false', JSON.stringify(col))
  })

  await testCase('R11. issuing to an unregistered client records the snapshot: recorded true, recipient_gstin NULL', async () => {
    const r = await issueAs(owner, unregistered, nx('r11'), { rate: 0, reverse: false })
    expect(r.ok === true, JSON.stringify(r))
    const snap = await snapshotOf(r.invoice_id)
    expect(snap.recipient_gstin_recorded === true && snap.recipient_gstin === null, JSON.stringify(snap))
  })

  await testCase('R12. issuing to a registered client records the snapshot: recorded true with the GSTIN', async () => {
    const fresh = await seedClient(agency, 'Registered client R12', GSTIN_A)
    const r = await issueAs(owner, fresh, nx('r12'))
    expect(r.ok === true, JSON.stringify(r))
    const snap = await snapshotOf(r.invoice_id)
    expect(snap.recipient_gstin_recorded === true && snap.recipient_gstin === GSTIN_A, JSON.stringify(snap))
  })

  await testCase('R13. a row written before the snapshot (no snapshot columns given) reads recorded false, GSTIN NULL', async () => {
    const id = await seedOldRow(agency, registered)
    const snap = await snapshotOf(id)
    expect(snap.recipient_gstin_recorded === false && snap.recipient_gstin === null, JSON.stringify(snap))
  })

  await testCase('R14. the freeze guard refuses changing recipient_gstin on an issued invoice (superuser write)', async () => {
    const fresh = await seedClient(agency, 'Registered client R14', GSTIN_A)
    const r = await issueAs(owner, fresh, nx('r14'))
    expect(r.ok === true, JSON.stringify(r))
    const changed = await raisedWith(() => su(`UPDATE public.agency_invoices SET recipient_gstin = $2 WHERE id = $1`, [r.invoice_id, GSTIN_B]))
    expect(changed && /cannot be changed/i.test(changed), `change: ${changed}`)
    const cleared = await raisedWith(() => su(`UPDATE public.agency_invoices SET recipient_gstin = NULL WHERE id = $1`, [r.invoice_id]))
    expect(cleared && /cannot be changed/i.test(cleared), `clear: ${cleared}`)
    const oldRow = await seedOldRow(agency, registered)
    const set = await raisedWith(() => su(`UPDATE public.agency_invoices SET recipient_gstin = $2 WHERE id = $1`, [oldRow, GSTIN_A]))
    expect(set && /cannot be changed/i.test(set), `backfill of an old row: ${set}`)
    expect((await recipientGstin(r.invoice_id)) === GSTIN_A, 'the stored GSTIN changed')
  })

  await testCase('R15. the freeze guard refuses flipping recipient_gstin_recorded either way', async () => {
    const r = await issueAs(owner, unregistered, nx('r15'), { rate: 0, reverse: false })
    expect(r.ok === true, JSON.stringify(r))
    const off = await raisedWith(() => su(`UPDATE public.agency_invoices SET recipient_gstin_recorded = false WHERE id = $1`, [r.invoice_id]))
    expect(off && /cannot be changed/i.test(off), `true -> false: ${off}`)
    const oldRow = await seedOldRow(agency, registered)
    const on = await raisedWith(() => su(`UPDATE public.agency_invoices SET recipient_gstin_recorded = true WHERE id = $1`, [oldRow]))
    expect(on && /cannot be changed/i.test(on), `false -> true: ${on}`)
    expect((await snapshotOf(r.invoice_id)).recipient_gstin_recorded === true, 'recorded flag changed')
  })

  await testCase('R16. an update that leaves both snapshot columns alone is still allowed by the guard', async () => {
    const r = await issueAs(owner, registered, nx('r16'))
    expect(r.ok === true, JSON.stringify(r))
    const e = await raisedWith(() =>
      su(`UPDATE public.agency_invoices SET recipient_gstin = recipient_gstin, recipient_gstin_recorded = recipient_gstin_recorded WHERE id = $1`, [r.invoice_id])
    )
    expect(e === null, `same-value update refused: ${e}`)
  })

  const failed = results.filter((r) => !r.pass)
  console.log(`\n${results.length - failed.length}/${results.length} cases passed`)
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('FATAL', error)
  process.exit(1)
})
