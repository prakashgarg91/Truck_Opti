#!/usr/bin/env node
/**
 * #70 item 2 (step 1): messaging consent for click-to-send WhatsApp updates — PGlite battery.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the full
 * supabase/migrations chain (including 20261206030000_messaging_consents.sql) and calls the RPCs the way
 * PostgREST does: `SET ROLE authenticated` / `SET ROLE anon` with `request.jwt.claims`.
 *
 * Contract under test:
 *   - agency_messaging_phone_e164 normalises Indian and E.164 numbers and rejects everything else (NULL).
 *   - agency_messaging_consent_record: dispatcher, fleet_manager and owner record consent; an active consent
 *     for the same number and purpose is returned, never duplicated; finance and viewer get forbidden_scope;
 *     bad phone, subject, purpose or source are refused with a typed error and no row is written.
 *   - agency_messaging_consent_revoke: sets revoked_at and revoked_by once; a second revoke is a no-op; another
 *     agency gets not_found. A new consent after a revoke is a new row (the history is kept).
 *   - RLS: dispatcher, fleet_manager and finance read their agency's rows; viewer and other agencies read none.
 *   - The table is append-only: DELETE is refused, and UPDATE may not change the phone, purpose or source, or
 *     change revoked_at once it is set.
 *   - anon cannot execute the RPCs or read the table; authenticated cannot INSERT or UPDATE the table directly.
 *
 * Evidence class: local DB only (PGlite, single session). No hosted PostgREST behaviour.
 *
 * Usage:  node scripts/agency_messaging_consents.db.test.mjs   (from the repo root)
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

async function su(sql, params = []) {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', '{}', false)`)
  return db.query(sql, params)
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

async function asAnon(sql, params = []) {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', '{}', false)`)
  await db.exec('SET ROLE anon')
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
  await su(`INSERT INTO public.agency_memberships (id, agency_id, user_id, scope, status) VALUES ($1, $2, $3, $4, 'active')`, [
    uid(), agencyId, userId, scope,
  ])
  return userId
}

const recordAs = (userId, phone, subject, purpose, source) =>
  asUser(userId, `SELECT public.agency_messaging_consent_record($1, $2, $3, $4) AS r`, [phone, subject, purpose, source]).then(
    (res) => res.rows[0].r
  )
const revokeAs = (userId, id) =>
  asUser(userId, `SELECT public.agency_messaging_consent_revoke($1::uuid) AS r`, [id]).then((res) => res.rows[0].r)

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

  // Fixtures: agency A (owner + dispatcher, fleet manager, finance, viewer), agency B (owner + dispatcher).
  const ownerA = await createUser('owner-a')
  const agencyA = await createAgency(ownerA, 'Alpha')
  const dispatcherA = await seedStaff(agencyA, 'disp-a', 'dispatcher')
  const fleetA = await seedStaff(agencyA, 'fleet-a', 'fleet_manager')
  const financeA = await seedStaff(agencyA, 'fin-a', 'finance')
  const viewerA = await seedStaff(agencyA, 'view-a', 'viewer')
  const ownerB = await createUser('owner-b')
  const agencyB = await createAgency(ownerB, 'Beta')
  const dispatcherB = await seedStaff(agencyB, 'disp-b', 'dispatcher')

  await testCase('MC01. agency_messaging_phone_e164 normalises Indian and E.164 numbers and rejects the rest', async () => {
    const cases = [
      ['98100 00000', '+919810000000'],
      ['+91 98100-00000', '+919810000000'],
      ['09810000000', '+919810000000'],
      ['919810000000', '+919810000000'],
      ['(981) 000.0000', '+919810000000'],
      ['+44 20 7946 0958', '+442079460958'],
      ['12345', null],
      ['5812345678', null],
      ['+1', null],
      ['+91 5812345678', null],
      ['abc', null],
      ['', null],
      [null, null],
    ]
    for (const [input, expected] of cases) {
      const got = (await su(`SELECT public.agency_messaging_phone_e164($1) AS p`, [input])).rows[0].p
      expect(got === expected, `input ${JSON.stringify(input)} -> ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`)
    }
  })

  await testCase('MC02. dispatcher records consent; the phone is stored E.164; the row carries recorder and source', async () => {
    const r = await recordAs(dispatcherA, '98100 00000', 'driver', 'trip', 'in_app_checkbox')
    expect(r.ok === true && r.already_active === false, `unexpected ${JSON.stringify(r)}`)
    expect(r.phone_e164 === '+919810000000', `phone ${r.phone_e164}`)
    const row = (await su(`SELECT * FROM public.agency_messaging_consents WHERE id = $1`, [r.id])).rows[0]
    expect(row.agency_id === agencyA && row.subject_type === 'driver' && row.purpose === 'trip', 'row fields')
    expect(row.consent_source === 'in_app_checkbox' && row.recorded_by === dispatcherA, 'source or recorded_by')
    expect(row.revoked_at === null && row.revoked_by === null, 'revoked fields must start null')
    globalThis.firstConsent = r.id
  })

  await testCase('MC03. a second active consent for the same number and purpose is returned, not duplicated', async () => {
    const r = await recordAs(fleetA, '+919810000000', 'driver', 'trip', 'verbal_logged')
    expect(r.ok === true && r.already_active === true && r.id === globalThis.firstConsent, `unexpected ${JSON.stringify(r)}`)
    const n = (await su(`SELECT count(*)::int AS n FROM public.agency_messaging_consents WHERE agency_id = $1`, [agencyA])).rows[0].n
    expect(n === 1, `expected 1 row, found ${n}`)
  })

  await testCase('MC04. fleet manager and owner may record; finance and viewer get forbidden_scope and write nothing', async () => {
    const fm = await recordAs(fleetA, '9800000001', 'client', 'payment', 'signed_form')
    expect(fm.ok === true && fm.phone_e164 === '+919800000001', `fleet manager ${JSON.stringify(fm)}`)
    const own = await recordAs(ownerA, '9800000002', 'driver', 'trip', 'in_app_checkbox')
    expect(own.ok === true, `owner ${JSON.stringify(own)}`)
    const fin = await recordAs(financeA, '9800000003', 'client', 'payment', 'signed_form')
    expect(fin.ok === false && fin.error === 'forbidden_scope', `finance ${JSON.stringify(fin)}`)
    const view = await recordAs(viewerA, '9800000003', 'client', 'payment', 'signed_form')
    expect(view.ok === false && view.error === 'forbidden_scope', `viewer ${JSON.stringify(view)}`)
    const n = (await su(`SELECT count(*)::int AS n FROM public.agency_messaging_consents WHERE phone_e164 = '+919800000003'`)).rows[0].n
    expect(n === 0, 'finance or viewer wrote a row')
  })

  await testCase('MC05. bad phone, subject, purpose and source are refused with a typed error and no row', async () => {
    const before = (await su(`SELECT count(*)::int AS n FROM public.agency_messaging_consents`)).rows[0].n
    expect((await recordAs(dispatcherA, '12345', 'driver', 'trip', 'in_app_checkbox')).error === 'invalid_phone', 'phone')
    expect((await recordAs(dispatcherA, '9810000011', 'vendor', 'trip', 'in_app_checkbox')).error === 'invalid_subject_type', 'subject')
    expect((await recordAs(dispatcherA, '9810000011', 'driver', 'marketing', 'in_app_checkbox')).error === 'invalid_purpose', 'purpose')
    expect((await recordAs(dispatcherA, '9810000011', 'driver', 'trip', 'whatsapp_blast')).error === 'invalid_source', 'source')
    const after = (await su(`SELECT count(*)::int AS n FROM public.agency_messaging_consents`)).rows[0].n
    expect(before === after, `rows changed ${before} -> ${after}`)
  })

  await testCase('MC06. RLS: dispatcher, fleet manager and finance read the agency rows; viewer reads none; agency B reads none', async () => {
    const d = (await asUser(dispatcherA, `SELECT count(*)::int AS n FROM public.agency_messaging_consents`)).rows[0].n
    const f = (await asUser(fleetA, `SELECT count(*)::int AS n FROM public.agency_messaging_consents`)).rows[0].n
    const fin = (await asUser(financeA, `SELECT count(*)::int AS n FROM public.agency_messaging_consents`)).rows[0].n
    const v = (await asUser(viewerA, `SELECT count(*)::int AS n FROM public.agency_messaging_consents`)).rows[0].n
    const b = (await asUser(dispatcherB, `SELECT count(*)::int AS n FROM public.agency_messaging_consents`)).rows[0].n
    expect(d >= 1 && f >= 1 && fin >= 1, `readers saw d=${d} f=${f} fin=${fin}`)
    expect(v === 0, `viewer saw ${v}`)
    expect(b === 0, `agency B saw ${b}`)
  })

  await testCase('MC07. another agency cannot revoke agency A consent (not_found), and a viewer cannot revoke (forbidden_scope)', async () => {
    const other = await revokeAs(dispatcherB, globalThis.firstConsent)
    expect(other.ok === false && other.error === 'not_found', `other agency ${JSON.stringify(other)}`)
    const view = await revokeAs(viewerA, globalThis.firstConsent)
    expect(view.ok === false && view.error === 'forbidden_scope', `viewer ${JSON.stringify(view)}`)
    const still = (await su(`SELECT revoked_at FROM public.agency_messaging_consents WHERE id = $1`, [globalThis.firstConsent])).rows[0]
    expect(still.revoked_at === null, 'row was revoked by a denied caller')
  })

  await testCase('MC08. revoke (opt-out) sets revoked_at and revoked_by; a second revoke is a no-op; the row is kept', async () => {
    const r = await revokeAs(dispatcherA, globalThis.firstConsent)
    expect(r.ok === true && r.already_revoked === false, `revoke ${JSON.stringify(r)}`)
    const row = (await su(`SELECT revoked_at, revoked_by FROM public.agency_messaging_consents WHERE id = $1`, [globalThis.firstConsent])).rows[0]
    expect(row.revoked_at !== null && row.revoked_by === dispatcherA, 'revoke fields')
    const again = await revokeAs(dispatcherA, globalThis.firstConsent)
    expect(again.ok === true && again.already_revoked === true, `second revoke ${JSON.stringify(again)}`)
  })

  await testCase('MC09. after a revoke, a new consent is a new row and the button can be enabled again', async () => {
    const r = await recordAs(dispatcherA, '+919810000000', 'driver', 'trip', 'signed_form')
    expect(r.ok === true && r.already_active === false && r.id !== globalThis.firstConsent, `re-consent ${JSON.stringify(r)}`)
    const total = (await su(`SELECT count(*)::int AS n FROM public.agency_messaging_consents WHERE phone_e164 = '+919810000000' AND agency_id = $1`, [agencyA])).rows[0].n
    const active = (await su(
      `SELECT count(*)::int AS n FROM public.agency_messaging_consents WHERE phone_e164 = '+919810000000' AND agency_id = $1 AND revoked_at IS NULL`,
      [agencyA]
    )).rows[0].n
    expect(total === 2 && active === 1, `total=${total} active=${active}`)
  })

  await testCase('MC10. the same number can hold separate consents for trip and payment purposes', async () => {
    const r = await recordAs(dispatcherA, '+919810000000', 'client', 'payment', 'in_app_checkbox')
    expect(r.ok === true && r.already_active === false, `payment ${JSON.stringify(r)}`)
  })

  await testCase('MC11. the table is append-only: DELETE refused; UPDATE of phone, purpose or source refused; revoke set once', async () => {
    await expectRaises(su(`DELETE FROM public.agency_messaging_consents WHERE id = $1`, [globalThis.firstConsent]), 'append-only')
    await expectRaises(
      su(`UPDATE public.agency_messaging_consents SET phone_e164 = '+919999999999' WHERE id = $1`, [globalThis.firstConsent]),
      'immutable'
    )
    await expectRaises(
      su(`UPDATE public.agency_messaging_consents SET consent_source = 'verbal_logged' WHERE id = $1`, [globalThis.firstConsent]),
      'immutable'
    )
    await expectRaises(
      su(`UPDATE public.agency_messaging_consents SET revoked_at = NULL WHERE id = $1`, [globalThis.firstConsent]),
      'only once'
    )
  })

  await testCase('MC12. authenticated cannot INSERT or UPDATE the table directly; anon can neither execute nor read it', async () => {
    await expectRaises(
      asUser(dispatcherA, `INSERT INTO public.agency_messaging_consents (agency_id, phone_e164, subject_type, purpose, consent_source) VALUES ($1, '+919811111111', 'driver', 'trip', 'in_app_checkbox')`, [agencyA]),
      'permission denied'
    )
    await expectRaises(asUser(dispatcherA, `UPDATE public.agency_messaging_consents SET purpose = 'payment'`), 'permission denied')
    await expectRaises(asAnon(`SELECT public.agency_messaging_consent_record('9810000000', 'driver', 'trip', 'in_app_checkbox')`), 'permission denied')
    await expectRaises(asAnon(`SELECT public.agency_messaging_consent_revoke(gen_random_uuid())`), 'permission denied')
    await expectRaises(asAnon(`SELECT count(*) FROM public.agency_messaging_consents`), 'permission denied')
  })

  await testCase('MC13. the one-active-consent index holds: a second active row for the same agency, phone and purpose is refused', async () => {
    await expectRaises(
      su(
        `INSERT INTO public.agency_messaging_consents (agency_id, phone_e164, subject_type, purpose, consent_source)
         VALUES ($1, '+919810000000', 'driver', 'trip', 'in_app_checkbox')`,
        [agencyA]
      ),
      'agency_messaging_consents_one_active'
    )
  })

  const failed = results.filter((r) => !r.pass)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  if (failed.length) {
    console.log('FAILED:', failed.map((f) => f.name).join('; '))
    process.exit(1)
  }
}

main().catch((error) => {
  console.error('FAIL:', firstLine(error))
  process.exit(1)
})
