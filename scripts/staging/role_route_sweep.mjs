#!/usr/bin/env node
/**
 * Role x route sweep against the HOSTED STAGING Supabase project (ref ydkhgclfjdksicpwqzmw) only.
 *
 *   node scripts/staging/role_route_sweep.mjs
 *
 * Modelled on scripts/staging/hosted_journey.browser.mjs. It:
 *   - refuses to run unless STAGING_SUPABASE_URL is https://ydkhgclfjdksicpwqzmw.supabase.co
 *   - starts the frontend itself: vite on port 5197 (cwd frontend/) with the staging URL and anon key
 *   - launches headless Chromium (Playwright via createRequire) and, per role, signs in through the real login form
 *     (public = signed out; customer = throwaway user; owner and staff = agency; driver; admin)
 *   - visits every route in src/App.tsx for every role, at 1280px and 390px wide (deny checks at 1280px only)
 *   - records, per visit: final URL path after redirects, "Something went wrong" error boundary text, blank page,
 *     horizontal overflow, uncaught page errors, console errors (counted and sampled), Supabase host HTTP >= 400
 *     or failed requests
 *   - judges each visit against the role map in App.tsx and ProtectedRoute.tsx:
 *       render: an allowed route must end on its own path (or the role home / redirect target stated below)
 *       deny:   a route the role may not use must redirect away, or show the PermissionDeniedState text
 *
 * Inputs (repo-relative, git-ignored, values are never printed or written to the outputs):
 *   .env.staging        STAGING_SUPABASE_URL, STAGING_SUPABASE_ANON_KEY
 *   .env.staging.users  SMOKE_<ROLE>_EMAIL / _PASSWORD (OWNER, STAFF, DRIVER, ADMIN, CUSTOMER), SMOKE_*_ID fixtures
 *
 * Outputs:
 *   evidence/staging/role-route-sweep.json   meta, counts per role, every row with per-width observations (no secrets)
 *   evidence/staging/role-route-sweep.md     role x route x PASS/FAIL x reason table
 *   stdout: one line per FAIL, then per-role counts; exit code 1 when any row FAILs
 *
 * Read-mostly: sign-ins and page loads only. No application source is edited. /test-payment is DEV-only in App.tsx and
 * is not part of the deployed route set, so it is excluded.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'

const here = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(here, '..', '..')
const require = createRequire(join(REPO, 'package.json'))
const REF = 'ydkhgclfjdksicpwqzmw'
const ENV_FILE = join(REPO, '.env.staging')
const USERS_FILE = join(REPO, '.env.staging.users')
const EVIDENCE = join(REPO, 'evidence', 'staging')
const OUT_JSON = join(EVIDENCE, 'role-route-sweep.json')
const OUT_MD = join(EVIDENCE, 'role-route-sweep.md')
const PORT = 5197
const APP = `http://localhost:${PORT}`
const DESKTOP = 1280
const MOBILE = 390
const NAV_TIMEOUT = 60000
const SETTLE_MS = 3000 // staff membership lookup precedes the guard redirect; 1.5 s was too short for /agency/rates
const ERROR_BOUNDARY = /Something went wrong/
const DENIED_TEXT = /Permission denied|do not have access|does not have access|not authori[sz]ed|access denied/i

// App home per app role (getDefaultHomePathForRole in ProtectedRoute.tsx). Public guests land on '/'.
const ROLE_HOME = { user: '/dashboard', agency: '/agency/dashboard', driver: '/driver/dashboard', admin: '/admin' }
const homeFor = (appRole) => (appRole ? ROLE_HOME[appRole] : '/')

// Sweep roles. appRole is what authStore resolves: owner and staff resolve to 'agency' (transport_agencies owner,
// agency_memberships active member); customer resolves to 'user'.
const ROLES = [
  { key: 'public', label: 'public (signed out)', appRole: null, login: null, creds: null },
  { key: 'customer', label: 'customer (user)', appRole: 'user', login: '/login', creds: 'CUSTOMER' },
  { key: 'owner', label: 'agency owner', appRole: 'agency', login: '/login?mode=agency', creds: 'OWNER' },
  { key: 'staff', label: 'agency staff', appRole: 'agency', login: '/login', creds: 'STAFF' },
  { key: 'driver', label: 'driver', appRole: 'driver', login: '/login', creds: 'DRIVER' },
  { key: 'admin', label: 'admin', appRole: 'admin', login: '/login', creds: 'ADMIN' },
]

// Route table mirrors App.tsx. modes:
//   home    '/' : RoleHome (landing for guests, role home for signed-in users)
//   public  open to everyone; signed-in roles may be sent home instead of seeing the page
//   redirect a route that is only a redirect; target depends on signed-in state
//   auth    any signed-in role (ProtectedRoute without allowedRoles); guests are sent to /login
//   role    RoleGate / ProtectedRoute allowedRoles: only the listed app roles; others are denied
//   target  for role routes, the path the page must end on (when App.tsx redirects inside the shell)
const P = (path) => ({ path, mode: 'public' })
const R = (path, roles, extra = {}) => ({ path, mode: 'role', roles, ...extra })
const CUST = ['user', 'admin']
const ROUTES = [
  { path: '/', mode: 'home' },
  P('/pricing'), P('/terms'), P('/privacy'), P('/contact'), P('/driver/register'), P('/agency/register'),
  P('/local-start'), P('/login'), P('/signup'), { ...P('/otp'), also: ['/login'] }, P('/forgot-password'), P('/reset-password'),
  { ...P('/auth/callback'), also: ['/'] }, P('/payment/callback'),
  { path: '/payment/success', mode: 'redirect', to: { signed: '/subscription', public: '/login' } },
  { path: '/checkout', mode: 'auth', also: ['/pricing'] },
  { path: '/subscription', mode: 'auth' },
  { path: '/support', mode: 'auth' },
  { path: '/invite/:token', mode: 'auth', c: () => '/invite/sweep-invalid-token', allowHttp: /agency_driver_invitation_accept/ },
  R('/dashboard', CUST), R('/packing', CUST), R('/routes', CUST), R('/tracking', CUST), R('/booking/new', CUST),
  R('/management', CUST), R('/management/customers', CUST), R('/sale-orders', CUST), R('/history', CUST),
  R('/profile', [...CUST, 'driver']),
  R('/management/trucks', [...CUST, 'agency']), R('/management/cartons', [...CUST, 'agency']),
  R('/settings/company', [...CUST, 'agency']),
  R('/invoice/:shipmentId', CUST, { c: (u) => `/invoice/${u.SMOKE_SHIPMENT_ID}`, allowHttp: /406 GET \/rest\/v1\/shipments/ }), // fixture shipment belongs to another customer: 406 is RLS refusing it, the page shows its not-found state
  R('/admin', ['admin']), R('/admin/drivers', ['admin']),
  R('/admin/drivers/:id', ['admin'], { c: (u) => `/admin/drivers/${u.SMOKE_DRIVER_ID}` }),
  R('/admin/agencies', ['admin']), R('/admin/payouts', ['admin']), R('/admin/contact', ['admin']),
  R('/admin/users', ['admin']), R('/admin/subscriptions', ['admin']), R('/admin/billing-settings', ['admin']),
  R('/admin/billing-ops', ['admin']),
  R('/driver/dashboard', ['driver']),
  R('/driver/trip/:jobId', ['driver'], { c: (u) => `/driver/trip/${u.SMOKE_JOB_ID}` }),
  R('/driver/earnings', ['driver']), R('/driver/history', ['driver']), R('/driver/profile', ['driver']),
  R('/driver/kyc', ['driver']),
  R('/agency/dashboard', ['agency']), R('/agency/fleet', ['agency']), R('/agency/jobs', ['agency']),
  R('/agency/billing', ['agency']), R('/agency/drivers', ['agency']),
  R('/agency/rates', ['agency'], { target: '/agency/clients', also: ['/agency/rates'] }), // viewer staff keep the URL and see the layout's no-access panel (AgencyLayout pageAllowed)
  R('/agency/team', ['agency']), R('/agency/clients', ['agency']),
  R('/agency/clients/:agreementId/tariffs', ['agency'], { c: () => `/agency/clients/${randomUUID()}/tariffs` }),
  R('/agency/orders/import', ['agency']), R('/agency/consignments', ['agency']), R('/agency/invoices', ['agency']),
  R('/agency/expenses', ['agency']), R('/agency/tracking', ['agency']), R('/agency/payroll', ['agency']),
  R('/agency/erp', ['agency']), R('/agency/orders/plan', ['agency']), R('/agency/profile', ['agency']),
].map((r) => ({ ...r, concrete: null }))

// ---------------------------------------------------------------------------------------------------------------
// inputs and guards
// ---------------------------------------------------------------------------------------------------------------
function parseEnvFile(path) {
  if (!existsSync(path)) throw new Error(`missing input file ${path}`)
  const out = {}
  for (const raw of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const i = line.indexOf('=')
    if (i < 1) continue
    out[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^["']|["']$/g, '')
  }
  return out
}

function loadInputs() {
  const env = parseEnvFile(ENV_FILE)
  const url = (env.STAGING_SUPABASE_URL ?? '').replace(/\/+$/, '')
  const anon = env.STAGING_SUPABASE_ANON_KEY ?? ''
  let host = ''
  try {
    host = new URL(url).hostname
  } catch {
    /* checked below */
  }
  if (!url.includes(REF) || host !== `${REF}.supabase.co`) throw new Error(`refusing to run: staging URL is not project ${REF}`)
  if (!anon) throw new Error('STAGING_SUPABASE_ANON_KEY is missing in the staging env file')
  const users = parseEnvFile(USERS_FILE)
  for (const k of ['SMOKE_JOB_ID', 'SMOKE_DRIVER_ID', 'SMOKE_SHIPMENT_ID']) {
    if (!users[k]) throw new Error(`${k} is missing in the staging users file`)
  }
  const creds = {}
  for (const r of ROLES) {
    if (!r.creds) continue
    const email = users[`SMOKE_${r.creds}_EMAIL`] ?? ''
    const password = users[`SMOKE_${r.creds}_PASSWORD`] ?? ''
    if (!email || !password) throw new Error(`SMOKE_${r.creds}_EMAIL or _PASSWORD is missing`)
    creds[r.key] = { email, password }
  }
  return { url, anon, host, users, creds }
}

let SECRETS = []
let SUPA_HOST = ''
let viteChild = null

/** Replace every known secret value. Keeps whitespace (used for files). */
function scrub(s) {
  let t = String(s ?? '')
  for (const v of SECRETS) if (v && v.length >= 6) t = t.split(v).join('[redacted]')
  return t
}

/** Scrub and collapse whitespace (used for one-line stdout and error text). */
function redact(s) {
  return scrub(s).replace(/\s+/g, ' ').trim()
}

function startVite(inputs) {
  const child = spawn('npx', ['vite', '--port', String(PORT), '--strictPort'], {
    cwd: join(REPO, 'frontend'),
    env: {
      ...process.env,
      VITE_SUPABASE_URL: inputs.url,
      VITE_SUPABASE_ANON_KEY: inputs.anon,
      VITE_AUTH_PASSWORD_ENABLED: 'true',
    },
    shell: true,
    windowsHide: true,
    stdio: 'ignore',
  })
  child.on('error', () => {})
  return child
}

function killVite() {
  const c = viteChild
  viteChild = null
  if (!c || c.exitCode !== null || !c.pid) return
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(c.pid), '/T', '/F'], { stdio: 'ignore' })
  else c.kill('SIGTERM')
}

async function waitHttp(url, ms, alive) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (!alive()) throw new Error('vite exited before it was ready')
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(3000) })
      if (r.status < 500) return
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new Error(`${url} did not answer within ${ms} ms`)
}

// ---------------------------------------------------------------------------------------------------------------
// browser helpers
// ---------------------------------------------------------------------------------------------------------------
const httpLog = [] // { method, path, status, failed } for the Supabase host only
const consoleLog = [] // { role, text } error-level console messages
const pageLog = [] // { role, text } uncaught page errors

async function newContext(browser, role) {
  const context = await browser.newContext({ viewport: { width: DESKTOP, height: 800 }, locale: 'en-IN' })
  const page = await context.newPage()
  context.on('response', (r) => {
    try {
      const u = new URL(r.url())
      if (u.hostname === SUPA_HOST) httpLog.push({ method: r.request().method(), path: u.pathname, status: r.status(), failed: false })
    } catch {
      /* ignore */
    }
  })
  context.on('requestfailed', (r) => {
    try {
      const u = new URL(r.url())
      if (u.hostname === SUPA_HOST) httpLog.push({ method: r.request().method(), path: u.pathname, status: 0, failed: true })
    } catch {
      /* ignore */
    }
  })
  page.on('pageerror', (e) => pageLog.push({ role, text: redact(e.message).slice(0, 200) }))
  page.on('console', (m) => {
    if (m.type() === 'error') consoleLog.push({ role, text: redact(m.text()).slice(0, 200) })
  })
  return { role, context, page }
}

async function signIn(ctx, loginPath, who) {
  const p = ctx.page
  await p.goto(`${APP}${loginPath}`, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT })
  await p.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {})
  await p.getByPlaceholder('your@email.com or login ID').fill(who.email, { timeout: NAV_TIMEOUT })
  await p.getByPlaceholder('Enter your password').fill(who.password, { timeout: NAV_TIMEOUT })
  await p.getByRole('button', { name: /sign in with password/i }).click({ timeout: NAV_TIMEOUT })
  try {
    await p.waitForURL((u) => !/^\/(login|otp|auth)(\/|$)/.test(u.pathname), { timeout: NAV_TIMEOUT })
  } catch {
    throw new Error(`still on ${new URL(p.url()).pathname} after sign-in`)
  }
  await p.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {})
  await p.waitForTimeout(SETTLE_MS)
  return new URL(p.url()).pathname
}

/** Load one path at one width and collect everything the judge needs. Log marks isolate this visit. */
async function visit(ctx, path, width) {
  const p = ctx.page
  await p.setViewportSize({ width, height: 800 })
  const httpMark = httpLog.length
  const pageMark = pageLog.length
  const conMark = consoleLog.length
  let navError = ''
  try {
    await p.goto(`${APP}${path}`, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT })
  } catch (e) {
    navError = redact(e?.message ?? e).split('\n')[0].slice(0, 160)
  }
  await p.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {})
  await p.waitForTimeout(SETTLE_MS)
  const final = new URL(p.url()).pathname
  const dom = await p.evaluate(() => ({
    text: document.body ? document.body.innerText : '',
    sw: document.documentElement.scrollWidth,
    iw: window.innerWidth,
  })).catch(() => ({ text: '', sw: 0, iw: 0 }))
  const http = httpLog
    .slice(httpMark)
    .filter((n) => n.status >= 400 || n.failed)
    .map((n) => (n.failed ? `request failed ${n.method} ${n.path}` : `HTTP ${n.status} ${n.method} ${n.path}`))
  return {
    width,
    navError,
    final,
    errorBoundary: ERROR_BOUNDARY.test(dom.text),
    denied: DENIED_TEXT.test(dom.text),
    blank: dom.text.trim().length < 15,
    hscrollPx: dom.sw > dom.iw ? dom.sw - dom.iw : 0,
    pageErrors: pageLog.slice(pageMark).map((e) => e.text),
    consoleErrorCount: consoleLog.length - conMark,
    consoleSample: consoleLog.slice(conMark, conMark + 3).map((e) => e.text),
    supabaseHttp: http,
  }
}

// ---------------------------------------------------------------------------------------------------------------
// expectation and judging
// ---------------------------------------------------------------------------------------------------------------
/** What must happen for this role on this route. kind 'render': final path must be in accept. 'deny': must not show. */
function plan(route, appRole, concrete) {
  const base = planBase(route, appRole, concrete)
  // route.also: extra final paths that are intended behaviour (for example /otp with no pending code goes to /login).
  // route.allowHttp: Supabase responses that are the intended answer to this route (a fake invite token is refused with 400).
  if (base.kind === 'render' && route.also) base.accept = [...base.accept, ...route.also]
  if (route.allowHttp) base.allowHttp = route.allowHttp
  return base
}

function planBase(route, appRole, concrete) {
  const signed = !!appRole
  switch (route.mode) {
    case 'home':
      return { kind: 'render', accept: [homeFor(appRole)], widths: [DESKTOP, MOBILE] }
    case 'public':
      return { kind: 'render', accept: signed ? [concrete, homeFor(appRole)] : [concrete], widths: [DESKTOP, MOBILE] }
    case 'redirect':
      return { kind: 'render', accept: [signed ? route.to.signed : route.to.public], widths: [DESKTOP, MOBILE] }
    case 'auth':
      return signed
        ? { kind: 'render', accept: [concrete], widths: [DESKTOP, MOBILE] }
        : { kind: 'deny', widths: [DESKTOP], expectFinal: '/login' }
    case 'role':
      return signed && route.roles.includes(appRole)
        ? { kind: 'render', accept: [route.target ?? concrete], widths: [DESKTOP, MOBILE] }
        : { kind: 'deny', widths: [DESKTOP] }
    default:
      throw new Error(`unknown mode ${route.mode}`)
  }
}

function judge(p, concrete, obs) {
  const reasons = []
  for (const o of obs) {
    const tag = `${o.width}px`
    if (o.navError) reasons.push(`${tag} navigation error: ${o.navError}`)
    if (p.kind === 'render' && !p.accept.includes(o.final)) {
      reasons.push(`${tag} final URL ${o.final} (expected ${p.accept.join(' or ')})`)
    }
    if (p.kind === 'deny' && o.final === concrete && !o.denied) {
      reasons.push(`${tag} protected page rendered for this role (still at ${o.final}, no denial shown)`)
    }
    if (o.errorBoundary) reasons.push(`${tag} error boundary "Something went wrong"`)
    if (o.blank) reasons.push(`${tag} blank page`)
    if (o.hscrollPx > 0) reasons.push(`${tag} horizontal overflow ${o.hscrollPx}px`)
    for (const e of o.pageErrors.slice(0, 2)) reasons.push(`${tag} uncaught page error: ${e}`)
    for (const h of o.supabaseHttp.filter((x) => !(p.allowHttp && p.allowHttp.test(x))).slice(0, 3)) reasons.push(`${tag} ${h}`)
  }
  return [...new Set(reasons)]
}

function describeRow(route, p, obs) {
  if (p.kind === 'deny') return `deny at ${obs.map((o) => `${o.width}px->${o.final}${o.denied ? ' (denial shown)' : ''}`).join(', ')}`
  return `render at ${obs.map((o) => `${o.width}px->${o.final}`).join(', ')}`
}

// ---------------------------------------------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------------------------------------------
async function main() {
  const started = new Date().toISOString()
  mkdirSync(EVIDENCE, { recursive: true })
  const results = []
  let browser = null
  let setupError = ''
  try {
    const inputs = loadInputs()
    SUPA_HOST = inputs.host
    SECRETS = [inputs.anon, ...Object.values(inputs.creds).map((c) => c.password)]
    const u = inputs.users
    for (const r of ROUTES) r.concrete = r.c ? r.c(u) : r.path

    viteChild = startVite(inputs)
    await waitHttp(APP, 150000, () => viteChild !== null && viteChild.exitCode === null)
    const { chromium } = require('playwright')
    browser = await chromium.launch({ headless: true })

    // Optional filters for targeted re-runs: SWEEP_ROLES=staff,owner SWEEP_ROUTES=/agency/rates,/agency/drivers
    const onlyRoles = process.env.SWEEP_ROLES?.split(',').filter(Boolean)
    const onlyRoutes = process.env.SWEEP_ROUTES?.split(',').filter(Boolean)
    for (const role of ROLES.filter((r) => !onlyRoles || onlyRoles.includes(r.key))) {
      const ctx = await newContext(browser, role.key)
      let signInError = ''
      if (role.creds) {
        try {
          await signIn(ctx, role.login, inputs.creds[role.key])
        } catch (e) {
          signInError = `sign-in failed for ${role.label}: ${redact(e?.message ?? e).split('\n')[0].slice(0, 160)}`
        }
      }
      for (const route of ROUTES.filter((r) => !onlyRoutes || onlyRoutes.includes(r.path))) {
        const p = plan(route, role.appRole, route.concrete)
        const row = { role: role.key, roleLabel: role.label, route: route.path, concrete: route.concrete, kind: p.kind, pass: true, reasons: [], observations: [], detail: '' }
        if (signInError) {
          row.pass = false
          row.reasons = [signInError]
          results.push(row)
          continue
        }
        for (const w of p.widths) {
          row.observations.push(await visit(ctx, route.concrete, w))
        }
        row.reasons = judge(p, route.concrete, row.observations)
        row.pass = row.reasons.length === 0
        row.detail = describeRow(route, p, row.observations)
        results.push(row)
        const tag = row.pass ? 'PASS' : 'FAIL'
        console.log(`${tag} ${role.key} ${route.concrete} ${row.pass ? '' : row.reasons.slice(0, 2).join('; ')}`.trimEnd())
      }
      await ctx.context.close().catch(() => {})
    }
  } catch (e) {
    setupError = redact(e?.message ?? e).split('\n')[0].slice(0, 260)
    console.log(`FAIL setup ${setupError}`)
  } finally {
    if (browser) await browser.close().catch(() => {})
    killVite()
  }

  const roleCounts = {}
  for (const r of ROLES) {
    const rows = results.filter((x) => x.role === r.key)
    roleCounts[r.key] = { label: r.label, appRole: r.appRole, PASS: rows.filter((x) => x.pass).length, FAIL: rows.filter((x) => !x.pass).length }
  }
  const fails = results.filter((x) => !x.pass)
  const report = {
    generated: started,
    finished: new Date().toISOString(),
    supabase_ref: REF,
    viewports: { desktop: DESKTOP, mobile: MOBILE },
    notes: [
      'Console errors are counted and sampled but do not fail a row (matches hosted_journey.browser.mjs). Uncaught page errors and Supabase HTTP >= 400 or failed requests do fail a row.',
      'Protected routes are opened at 1280px only for roles that may not use them (deny checks).',
      '/test-payment is DEV-only in App.tsx and excluded.',
      'Staff is judged as agency (agency_memberships active member). If the staff member has no active membership, authStore resolves them to user and the agency rows FAIL.',
    ],
    setup_error: setupError || null,
    counts: roleCounts,
    total: { rows: results.length, PASS: results.length - fails.length, FAIL: fails.length },
    results: results.map((x) => ({
      role: x.role,
      route: x.route,
      concrete: x.concrete,
      expectation: x.kind,
      pass: x.pass,
      reasons: x.reasons,
      observations: x.observations.map((o) => ({
        width: o.width,
        final: o.final,
        errorBoundary: o.errorBoundary,
        blank: o.blank,
        hscrollPx: o.hscrollPx,
        pageErrors: o.pageErrors.length,
        consoleErrorCount: o.consoleErrorCount,
        consoleSample: o.consoleSample,
        supabaseHttp: o.supabaseHttp,
      })),
    })),
  }
  writeFileSync(OUT_JSON, scrub(JSON.stringify(report, null, 2)) + '\n')

  const md = []
  md.push('# Role x route sweep (hosted staging, ref ' + REF + ')')
  md.push('')
  md.push(`Generated ${started}. Widths: ${DESKTOP}px and ${MOBILE}px (deny checks at ${DESKTOP}px only). Raw data: role-route-sweep.json.`)
  md.push('')
  md.push('| Role | PASS | FAIL |')
  md.push('| --- | ---: | ---: |')
  for (const r of ROLES) md.push(`| ${r.label} | ${roleCounts[r.key].PASS} | ${roleCounts[r.key].FAIL} |`)
  md.push('')
  md.push('| Role | Route | Result | Reason |')
  md.push('| --- | --- | --- | --- |')
  for (const x of results) {
    const reason = x.pass ? x.detail : x.reasons.join('; ')
    md.push(`| ${x.role} | ${x.concrete} | ${x.pass ? 'PASS' : 'FAIL'} | ${reason.replace(/\|/g, '\\|')} |`)
  }
  md.push('')
  writeFileSync(OUT_MD, scrub(md.join('\n')) + '\n')

  console.log(`TOTAL rows ${report.total.rows} PASS ${report.total.PASS} FAIL ${report.total.FAIL}`)
  for (const r of ROLES) console.log(`  ${r.key}: PASS ${roleCounts[r.key].PASS} FAIL ${roleCounts[r.key].FAIL}`)
  process.exitCode = fails.length > 0 || setupError ? 1 : 0
}

process.on('SIGINT', () => {
  killVite()
  process.exit(130)
})
process.on('SIGTERM', () => {
  killVite()
  process.exit(143)
})

main()
