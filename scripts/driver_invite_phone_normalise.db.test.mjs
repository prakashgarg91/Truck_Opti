#!/usr/bin/env node
/**
 * AUTH-1 (gap audit, auth.md): every driver invitation failed with "Different account". DriverInvitationsPanel saves
 * the invited phone as +91XXXXXXXXXX, DriverRegisterPage saved drivers.phone as a bare 10-digit number, and
 * agency_driver_invitation_accept compared the two raw strings. This battery proves the additive migration
 * 20261210020000_driver_invite_phone_normalise.sql, which compares both sides normalised to E.164.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the full supabase/migrations chain
 * and calls the RPCs the way PostgREST does per request: `SET ROLE authenticated` with `request.jwt.claims`.
 *
 * Contract under test:
 *   - UI-shaped: the invite is created with +91XXXXXXXXXX (what the panel sends), the driver row holds the bare
 *     10 digits (what driver registration saved before this fix), and acceptance succeeds.
 *   - The reverse (bare invite, +91 driver), spaces, a leading 0 and a 91 prefix also match.
 *   - A different number is still refused with invitation_recipient_mismatch.
 *   - Two equal raw strings that are not Indian mobiles still match (no behaviour lost).
 *   - The function keeps its signature, SECURITY DEFINER, search_path and EXECUTE grants.
 *
 * Evidence class: local DB only (PGlite, single session). No hosted PostgREST behaviour.
 *
 * Usage:  node scripts/driver_invite_phone_normalise.db.test.mjs   (from the repo root)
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

let seq = 0
const uid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`

async function actAs(sub) {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, [
    sub ? JSON.stringify({ sub, role: 'authenticated' }) : '{}',
  ])
  await db.exec('SET ROLE authenticated')
}

async function actAsService() {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', '{}', false)`)
}

async function asUser(userId, sql, params = []) {
  await actAs(userId)
  try {
    return await db.query(sql, params)
  } finally {
    await actAsService()
  }
}

async function su(sql, params = []) {
  await actAsService()
  return db.query(sql, params)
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
    `INSERT INTO public.transport_agencies (id, user_id, company_name, city, status, gstin, pan_number)
     VALUES ($1, $2, $3, 'Delhi', 'approved', $4, $5)`,
    [id, ownerId, `${tag} Transport Pvt Ltd`, `07ABCDE${1000 + seq}A1Z5`, `ABCDE${4000 + seq}Q`]
  )
  return id
}

/** Approved driver with the phone exactly as given (the shape the registration form stored). */
async function createDriver(tag, phone) {
  const userId = await createUser(tag)
  await su(
    `INSERT INTO public.drivers (id, user_id, full_name, phone, vehicle_type, status, is_online, pan_number)
     VALUES ($1, $2, $3, $4, 'eicher_14ft', 'approved', true, 'ABCDE1234F')`,
    [uid(), userId, `${tag} Driver`, phone]
  )
  return userId
}

const rpc = async (userId, sql, params) => (await asUser(userId, `SELECT ${sql} AS r`, params)).rows[0].r

let keyN = 0
async function invite(ownerId, phone) {
  const env = await rpc(ownerId, 'public.agency_driver_invitation_create($1, 7, $2)', [phone, `dp-invite-${++keyN}`])
  expect(env && env.ok === true && typeof env.token === 'string', `invite ${phone}: ${JSON.stringify(env)}`)
  return env.token
}

async function expectAccepted(driverUserId, token, label) {
  const env = await rpc(driverUserId, 'public.agency_driver_invitation_accept($1)', [token])
  expect(env && env.ok === true && env.state === 'accepted', `${label}: ${JSON.stringify(env)}`)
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

  const owner = await createUser('dp-owner')
  await createAgency(owner, 'Phone Norm')

  await testCase('DP01. UI-shaped: invite +91XXXXXXXXXX, driver row bare 10 digits -> acceptance succeeds', async () => {
    const driver = await createDriver('dp-bare', '9876543210')
    const token = await invite(owner, '+919876543210')
    await expectAccepted(driver, token, 'DP01')
  })

  await testCase('DP02. reverse: bare 10-digit invite, driver row +91XXXXXXXXXX -> acceptance succeeds', async () => {
    const driver = await createDriver('dp-plus', '+919876543211')
    const token = await invite(owner, '9876543211')
    await expectAccepted(driver, token, 'DP02')
  })

  await testCase('DP03. driver phone with spaces, a leading 0 or a 91 prefix matches the +91 invite', async () => {
    const spaced = await createDriver('dp-spaced', '98765 43212')
    await expectAccepted(spaced, await invite(owner, '+919876543212'), 'DP03 spaces')
    const trunk = await createDriver('dp-trunk', '09876543213')
    await expectAccepted(trunk, await invite(owner, '+919876543213'), 'DP03 trunk 0')
    const cc = await createDriver('dp-cc', '919876543214')
    await expectAccepted(cc, await invite(owner, '+919876543214'), 'DP03 91 prefix')
  })

  await testCase('DP04. a different number is still refused with invitation_recipient_mismatch', async () => {
    const driver = await createDriver('dp-other', '9876543299')
    const token = await invite(owner, '+919876543215')
    const env = await rpc(driver, 'public.agency_driver_invitation_accept($1)', [token])
    expect(env && env.ok === false && env.error === 'invitation_recipient_mismatch', `DP04: ${JSON.stringify(env)}`)
  })

  await testCase('DP05. two equal raw strings that are not Indian mobiles still match (behaviour kept)', async () => {
    const driver = await createDriver('dp-raw', '1234567890')
    await expectAccepted(driver, await invite(owner, '1234567890'), 'DP05')
  })

  await testCase('DP06. signature, SECURITY DEFINER, search_path and EXECUTE grants are unchanged', async () => {
    const fn = (
      await su(
        `SELECT p.prosecdef, p.proconfig, pg_get_function_identity_arguments(p.oid) AS args,
                pg_get_function_result(p.oid) AS result,
                has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
                has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public' AND p.proname = 'agency_driver_invitation_accept'`
      )
    ).rows
    expect(fn.length === 1, `expected one overload, got ${fn.length}`)
    const f = fn[0]
    expect(f.args === 'p_token text' && f.result === 'jsonb', `signature ${f.args} -> ${f.result}`)
    expect(f.prosecdef === true, 'not SECURITY DEFINER')
    expect(JSON.stringify(f.proconfig) === JSON.stringify(['search_path=public']), `proconfig ${JSON.stringify(f.proconfig)}`)
    expect(f.auth_exec === true && f.anon_exec === false, `grants auth=${f.auth_exec} anon=${f.anon_exec}`)
  })

  const failed = results.filter((r) => !r.pass)
  console.log(`\n${results.length - failed.length}/${results.length} cases passed`)
  if (failed.length) {
    console.log('FAILED:', failed.map((f) => f.name).join('; '))
    process.exit(1)
  }
}

main().catch((error) => {
  console.error('FAIL:', firstLine(error))
  process.exit(1)
})
