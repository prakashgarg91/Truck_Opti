#!/usr/bin/env node
/**
 * Issue #71: Tally / Busy voucher export mappings. PGlite battery.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the full supabase/migrations chain
 * (including 20261206020000_agency_tally_mappings.sql) and calls the RPC the way PostgREST does:
 * `SET ROLE authenticated` with `request.jwt.claims`.
 *
 * Contract under test:
 *   - agency_tally_mapping_save: owner and finance scope may save; dispatcher and viewer are refused by scope;
 *     another agency's owner cannot save for this agency and cannot name a client of this agency.
 *   - Every refusal (bad field, duplicate ledger, bad override, unknown client) is returned before any write:
 *     the stored mapping and the override set are unchanged afterwards.
 *   - A valid save replaces the mapping and the override set in one call; a second save replaces both again.
 *   - Text is stored as typed. XML escaping is the exporter's job, so markup characters are accepted here.
 *   - Finance and owner read the mapping through RLS; dispatcher, viewer, other agencies and anon read nothing.
 *   - No client role can write the two tables directly (no INSERT, UPDATE or DELETE grant).
 *
 * Evidence class: local DB only (PGlite, single session). No hosted PostgREST behaviour.
 *
 * Usage:  node scripts/agency_tally_mappings.db.test.mjs   (from the repo root)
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

let nonce = 0
async function seedClient(agencyId, clientName) {
  const id = uid()
  await su(
    `INSERT INTO public.agency_client_agreements (id, agency_id, client_name, status, idempotency_key, client_gstin)
     VALUES ($1, $2, $3, 'active', $4, '27ABCDE1234F1Z5')`,
    [id, agencyId, clientName, `tally-client-${++nonce}`]
  )
  return id
}

const SAVE_SQL = `SELECT public.agency_tally_mapping_save($1::jsonb, $2::jsonb) AS r`

const validMapping = (over = {}) => ({
  tally_company_name: 'Test Transport Co',
  voucher_type_name: 'Sales',
  income_ledger: 'Freight Income',
  igst_ledger: 'Output IGST',
  cgst_ledger: 'Output CGST',
  sgst_ledger: 'Output SGST',
  tds_ledger: 'TDS Receivable',
  round_off_ledger: 'Round Off',
  party_group: 'Sundry Debtors',
  party_name_source: 'legal',
  date_format: 'YYYYMMDD',
  include_narration: true,
  create_missing_masters: false,
  ...over,
})

const saveAs = (userId, mapping, overrides = []) =>
  asUser(userId, SAVE_SQL, [JSON.stringify(mapping), JSON.stringify(overrides)]).then((r) => r.rows[0].r)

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

  const ownerA = await createUser('tally-owner-a')
  const agencyA = await createAgency(ownerA, 'Tally A')
  const clientA = await seedClient(agencyA, 'Acme & Sons <Pvt> Ltd')
  const clientA2 = await seedClient(agencyA, 'Beta Logistics')
  const dispatcherA = await seedStaff(agencyA, 'tally-disp-a', 'dispatcher')
  const viewerA = await seedStaff(agencyA, 'tally-view-a', 'viewer')
  const financeA = await seedStaff(agencyA, 'tally-fin-a', 'finance')
  const ownerB = await createUser('tally-owner-b')
  const agencyB = await createAgency(ownerB, 'Tally B')
  const clientB = await seedClient(agencyB, 'Other Agency Client')

  const mappingRow = (agencyId) =>
    suOne(`SELECT * FROM public.agency_tally_mappings WHERE agency_id = $1`, [agencyId])
  const overrideRows = async (agencyId) =>
    (await su(`SELECT client_id, party_ledger_name, trade_name FROM public.agency_tally_client_overrides WHERE agency_id = $1 ORDER BY client_id`, [agencyId])).rows

  await testCase('T1. the owner saves a mapping and the row holds exactly what was sent', async () => {
    const r = await saveAs(ownerA, validMapping({ tally_company_name: 'Test Transport Co' }))
    expect(r.ok === true, JSON.stringify(r))
    const row = await mappingRow(agencyA)
    expect(row && row.tally_company_name === 'Test Transport Co' && row.voucher_type_name === 'Sales', JSON.stringify(row))
    expect(row.party_group === 'Sundry Debtors' && row.party_name_source === 'legal' && row.date_format === 'YYYYMMDD', 'defaults not stored')
    expect(row.include_narration === true && row.create_missing_masters === false, 'booleans not stored')
    expect(row.updated_by === ownerA, 'the saver is not stamped')
  })

  await testCase('T2. dispatcher and viewer cannot save: refused by scope, nothing written', async () => {
    const before = await mappingRow(agencyA)
    for (const who of [dispatcherA, viewerA]) {
      await expectRaises(asUser(who, SAVE_SQL, [JSON.stringify(validMapping({ voucher_type_name: 'Hijack' })), '[]']), 'Your access scope does not allow this action.')
    }
    expect((await mappingRow(agencyA)).voucher_type_name === before.voucher_type_name, 'a refused save changed the mapping')
  })

  await testCase('T3. finance scope may save', async () => {
    const r = await saveAs(financeA, validMapping({ voucher_type_name: 'Freight Sales' }))
    expect(r.ok === true, JSON.stringify(r))
    expect((await mappingRow(agencyA)).voucher_type_name === 'Freight Sales', 'finance save did not apply')
  })

  await testCase('T4. another agency owner saves only their own agency (the call answers for their agency, never ours)', async () => {
    const r = await saveAs(ownerB, validMapping({ voucher_type_name: 'B Sales' }))
    expect(r.ok === true, JSON.stringify(r))
    expect((await mappingRow(agencyA)).voucher_type_name === 'Freight Sales', 'agency B save changed agency A')
    expect((await mappingRow(agencyB)).voucher_type_name === 'B Sales', 'agency B save did not land on agency B')
  })

  await testCase('T5. a duplicate ledger name across the six roles is refused, and nothing is written', async () => {
    const before = await mappingRow(agencyA)
    const r = await saveAs(ownerA, validMapping({ voucher_type_name: 'Changed', round_off_ledger: 'freight income' }))
    expect(r.ok === false && r.error === 'duplicate_ledger', JSON.stringify(r))
    expect((await mappingRow(agencyA)).voucher_type_name === before.voucher_type_name, 'a duplicate-ledger refusal wrote')
  })

  await testCase('T6. bad fields are refused with the field named, and nothing is written', async () => {
    const before = await mappingRow(agencyA)
    const cases = [
      [{ party_name_source: 'brand' }, 'party_name_source'],
      [{ date_format: 'MM/DD/YYYY' }, 'date_format'],
      [{ include_narration: 'yes' }, 'include_narration'],
      [{ create_missing_masters: 1 }, 'create_missing_masters'],
      [{ income_ledger: '   ' }, 'income_ledger'],
      [{ tds_ledger: 'TDS\u0007Receivable' }, 'tds_ledger'],
      [{ tally_company_name: 'x'.repeat(201) }, 'tally_company_name'],
      [{ voucher_type_name: 'y'.repeat(101) }, 'voucher_type_name'],
    ]
    for (const [over, field] of cases) {
      const r = await saveAs(ownerA, validMapping({ voucher_type_name: 'Refused', ...over }))
      expect(r.ok === false && r.error === 'invalid_mapping' && r.field === field, `${field}: ${JSON.stringify(r)}`)
    }
    expect((await mappingRow(agencyA)).voucher_type_name === before.voucher_type_name, 'a refused field wrote the mapping')
  })

  await testCase('T7. an override for another agency client is refused: nothing replaced', async () => {
    const before = await overrideRows(agencyA)
    const r = await saveAs(ownerA, validMapping(), [{ client_id: clientA, party_ledger_name: 'Acme Ledger' }, { client_id: clientB, party_ledger_name: 'Stolen' }])
    expect(r.ok === false && r.error === 'client_not_found' && r.index === 1, JSON.stringify(r))
    expect(JSON.stringify(await overrideRows(agencyA)) === JSON.stringify(before), 'a refused override set changed the table')
  })

  await testCase('T8. a valid override set replaces the previous set in one call; an empty row is skipped', async () => {
    const r = await saveAs(
      ownerA,
      validMapping(),
      [
        { client_id: clientA, party_ledger_name: 'Acme & Sons Ledger', trade_name: 'Acme' },
        { client_id: clientA2, party_ledger_name: '', trade_name: '' },
        { client_id: clientA2, trade_name: 'Beta Trades' },
      ]
    )
    expect(r.ok === true && r.overrides === 2, JSON.stringify(r))
    const rows = await overrideRows(agencyA)
    expect(rows.length === 2, `expected 2 override rows, got ${rows.length}`)
    expect(rows.some((x) => x.client_id === clientA && x.party_ledger_name === 'Acme & Sons Ledger' && x.trade_name === 'Acme'), 'client A override not stored')
    expect(rows.some((x) => x.client_id === clientA2 && x.party_ledger_name === null && x.trade_name === 'Beta Trades'), 'client B2 trade-only override not stored')
  })

  await testCase('T9. a duplicate client in the override list is refused and the previous overrides survive', async () => {
    const before = await overrideRows(agencyA)
    const r = await saveAs(ownerA, validMapping(), [{ client_id: clientA, party_ledger_name: 'One' }, { client_id: clientA, party_ledger_name: 'Two' }])
    expect(r.ok === false && r.error === 'duplicate_client' && r.index === 1, JSON.stringify(r))
    expect(JSON.stringify(await overrideRows(agencyA)) === JSON.stringify(before), 'a duplicate-client refusal replaced the overrides')
  })

  await testCase('T10. a second save replaces the mapping and the override set again', async () => {
    const r = await saveAs(ownerA, validMapping({ voucher_type_name: 'Sales', create_missing_masters: true }), [])
    expect(r.ok === true && r.overrides === 0, JSON.stringify(r))
    expect((await mappingRow(agencyA)).create_missing_masters === true, 'create_missing_masters not saved')
    expect((await overrideRows(agencyA)).length === 0, 'an empty override list did not clear the table')
  })

  await testCase('T11. markup and ampersands are stored as typed (escaping belongs to the exporter)', async () => {
    const r = await saveAs(ownerA, validMapping({ tally_company_name: 'A & B <Traders> "Ltd"' }))
    expect(r.ok === true, JSON.stringify(r))
    expect((await mappingRow(agencyA)).tally_company_name === 'A & B <Traders> "Ltd"', 'text was altered on save')
  })

  await testCase('T12. the owner and finance read the mapping; dispatcher, viewer and agency B read nothing', async () => {
    for (const who of [ownerA, financeA]) {
      const rows = (await asUser(who, `SELECT agency_id FROM public.agency_tally_mappings`)).rows
      expect(rows.length === 1 && rows[0].agency_id === agencyA, `reader ${who} saw ${rows.length} rows`)
    }
    for (const who of [dispatcherA, viewerA, ownerB]) {
      const rows = (await asUser(who, `SELECT agency_id FROM public.agency_tally_mappings WHERE agency_id = $1`, [agencyA])).rows
      expect(rows.length === 0, `non-finance reader ${who} saw agency A mapping`)
    }
    const overrideAsDispatcher = (await asUser(dispatcherA, `SELECT client_id FROM public.agency_tally_client_overrides`)).rows
    expect(overrideAsDispatcher.length === 0, 'dispatcher read override rows')
  })

  await testCase('T13. anon cannot read the tables and no client role can write them directly', async () => {
    await db.exec('RESET ROLE')
    await db.exec('SET ROLE anon')
    try {
      await expectRaises(db.query(`SELECT count(*) FROM public.agency_tally_mappings`), 'permission denied')
    } finally {
      await db.exec('RESET ROLE')
    }
    await expectRaises(
      asUser(ownerA, `UPDATE public.agency_tally_mappings SET voucher_type_name = 'Direct' WHERE agency_id = $1`, [agencyA]),
      'permission denied'
    )
    await expectRaises(
      asUser(ownerA, `INSERT INTO public.agency_tally_client_overrides (agency_id, client_id, party_ledger_name) VALUES ($1, $2, 'Direct')`, [agencyA, clientA]),
      'permission denied'
    )
    await expectRaises(asUser(ownerA, `DELETE FROM public.agency_tally_client_overrides WHERE agency_id = $1`, [agencyA]), 'permission denied')
  })

  await testCase('T14. the save RPC is not executable by anon', async () => {
    await db.exec('RESET ROLE')
    await db.exec('SET ROLE anon')
    try {
      await expectRaises(db.query(SAVE_SQL, [JSON.stringify(validMapping()), '[]']), 'permission denied')
    } finally {
      await db.exec('RESET ROLE')
    }
  })

  const failed = results.filter((r) => !r.pass)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('FATAL', error)
  process.exit(1)
})
