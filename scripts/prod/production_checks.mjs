#!/usr/bin/env node
// Read-only production checks for docs/PRODUCTION-CUTOVER.md step 11.
//
//   PROD_SUPABASE_URL=https://<new-ref>.supabase.co \
//   PROD_SUPABASE_ANON_KEY=<anon key> \
//   node scripts/prod/production_checks.mjs
//
// What it does (nothing here writes to the database):
//   1. auth health probe
//   2. every JWT-verified Edge function answers 401 without a token
//   3. razorpay-webhook answers 400 on a bad/missing signature
//   4. erp-ingest refuses a request without its secret (4xx)
//   5. anon cannot read platform_billing_settings rows
//   6. platform_gst_registered() is callable (value printed, not judged)
//
// Refuses to run against staging (ydkhgclfjdksicpwqzmw) or the paused legacy
// project (jbxncejtcbpcronndqlx), per the cutover rules. The anon key is never
// printed. Exit 0 only when every hard check passes.

import { readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const FORBIDDEN_REFS = ['ydkhgclfjdksicpwqzmw', 'jbxncejtcbpcronndqlx']
// resolve-login-identifier is public by design (called before sign-in, rate limited); webhook-dispatch is
// intentionally not deployed for the pilot (docs/WEBHOOKS.md, 'Pilot status').
const NO_JWT_FUNCTIONS = ['razorpay-webhook', 'erp-ingest', 'resolve-login-identifier', 'webhook-dispatch']

const url = (process.env.PROD_SUPABASE_URL || '').replace(/\/+$/, '')
const anonKey = process.env.PROD_SUPABASE_ANON_KEY || ''

function fail(message) {
  console.error(`production_checks: ${message}`)
  process.exit(2)
}

if (!url || !anonKey) {
  fail('set PROD_SUPABASE_URL and PROD_SUPABASE_ANON_KEY in your shell first (never in a file this script reads)')
}
if (!/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(url)) {
  fail(`PROD_SUPABASE_URL does not look like a Supabase project URL: ${url}`)
}
const ref = url.match(/^https:\/\/([a-z0-9]{20})\.supabase\.co$/)[1]
if (FORBIDDEN_REFS.includes(ref)) {
  fail(`refusing to run against ${ref} (staging / paused legacy project — see docs/PRODUCTION-CUTOVER.md)`)
}

const functionNames = readdirSync(join(ROOT, 'supabase', 'functions'), { withFileTypes: true })
  .filter((d) => d.isDirectory() && d.name !== '_shared')
  .map((d) => d.name)
const jwtFunctions = functionNames.filter((n) => !NO_JWT_FUNCTIONS.includes(n))

const results = []
function record(name, pass, detail) {
  results.push({ name, pass, detail })
  console.log(`[${pass ? 'PASS' : 'FAIL'}] ${name}${detail ? `: ${detail}` : ''}`)
}

async function request(path, { method = 'GET', body, headers = {} } = {}) {
  const res = await fetch(`${url}${path}`, {
    method,
    headers: { apikey: anonKey, 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  let json = null
  const text = await res.text()
  try {
    json = JSON.parse(text)
  } catch {
    // non-JSON response body (kept for diagnostics)
  }
  return { status: res.status, json, text: text.slice(0, 200) }
}

// 1. auth health
try {
  const r = await request('/auth/v1/health')
  record('auth_health', r.status === 200, `status ${r.status}`)
} catch (e) {
  record('auth_health', false, e.message)
}

// 2. JWT-verified functions refuse a token-less call
for (const name of jwtFunctions) {
  try {
    const r = await request(`/functions/v1/${name}`, { method: 'POST', body: {} })
    record(`edge_jwt_enforced:${name}`, r.status === 401, `status ${r.status}`)
  } catch (e) {
    record(`edge_jwt_enforced:${name}`, false, e.message)
  }
}

// 3. razorpay-webhook refuses a missing signature
try {
  const r = await request('/functions/v1/razorpay-webhook', { method: 'POST', body: {} })
  record('razorpay_webhook_bad_signature', r.status === 400, `status ${r.status}`)
} catch (e) {
  record('razorpay_webhook_bad_signature', false, e.message)
}

// 4. erp-ingest refuses a request without its secret
try {
  const r = await request('/functions/v1/erp-ingest', { method: 'POST', body: {} })
  record('erp_ingest_no_secret', r.status >= 400 && r.status < 500, `status ${r.status}`)
} catch (e) {
  record('erp_ingest_no_secret', false, e.message)
}

// 5. anon cannot read billing settings rows
try {
  const r = await request('/rest/v1/platform_billing_settings?select=legal_name&limit=1')
  const anonBlocked = r.status === 401 || r.status === 403 || (r.status === 200 && Array.isArray(r.json) && r.json.length === 0)
  record('anon_cannot_read_billing_settings', anonBlocked, `status ${r.status}${r.status === 200 ? `, rows ${r.json.length}` : ''}`)
} catch (e) {
  record('anon_cannot_read_billing_settings', false, e.message)
}

// 6. GST flag RPC is callable (informational — compare with the Admin screen, cutover step 11)
try {
  const r = await request('/rest/v1/rpc/platform_gst_registered', { method: 'POST', body: {} })
  const value = r.json === true || r.json === false ? String(r.json) : r.text || `status ${r.status}`
  record('platform_gst_registered_callable', r.status === 200, `gst_registered=${value}`)
} catch (e) {
  record('platform_gst_registered_callable', false, e.message)
}

const failed = results.filter((r) => !r.pass)
console.log(`\nproduction_checks: ${results.length - failed.length}/${results.length} checks passed (project ref ${ref})`)
process.exit(failed.length === 0 ? 0 : 1)
