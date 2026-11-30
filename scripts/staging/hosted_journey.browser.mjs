#!/usr/bin/env node
/**
 * Real-browser journey against the HOSTED STAGING Supabase project (ref ydkhgclfjdksicpwqzmw).
 * Complements scripts/staging/hosted_smoke.mjs (API smoke). Mirrors the step structure of
 * scripts/harness/journey.browser.mjs, but uses the real backend (no shim), so Edge-backed pages work.
 *
 *   node scripts/staging/hosted_journey.browser.mjs
 *
 * What it does:
 *   - refuses to run unless the staging URL is https://ydkhgclfjdksicpwqzmw.supabase.co
 *   - starts the frontend itself: vite on port 5197 (cwd frontend/) with VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY,
 *     VITE_AUTH_PASSWORD_ENABLED=true taken from the staging files; kills the vite tree (taskkill /T) at the end
 *   - launches headless Chromium (Playwright), signs in each smoke role through the real login form and walks real
 *     pages with assertions; captures console errors, uncaught page errors and every HTTP >= 400 (or failed request)
 *     to the Supabase host (a FAIL unless listed in EXPECTED_HTTP)
 *
 * Inputs (absolute paths in the primary checkout; git-ignored; values are never printed or copied):
 *   D:/Github/Truck_Opti/.env.staging        STAGING_SUPABASE_URL, STAGING_SUPABASE_ANON_KEY
 *   D:/Github/Truck_Opti/.env.staging.users  SMOKE_<ROLE>_EMAIL, SMOKE_<ROLE>_PASSWORD (OWNER, STAFF, DRIVER, ADMIN)
 *
 * Output:
 *   stdout: one line per step  PASS|FAIL|SKIP id description (detail); exit code 1 on any FAIL
 *   evidence/staging/journey/<id>-<role>.png        one screenshot per step (never of a login form with values typed)
 *   evidence/staging/journey/hosted-journey-<date>.json   counts, steps, HTTP/console capture (no secrets)
 *
 * Read-mostly: sign-ins and page loads only. The order import uploads one tiny CSV to the REVIEW step and is never
 * saved. No payment flow, no Supabase CLI, no service-role key, no application source is edited.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(here, '..', '..')
const REF = 'ydkhgclfjdksicpwqzmw'
const PRIMARY_ENV = 'D:/Github/Truck_Opti/.env.staging'
const PRIMARY_USERS = 'D:/Github/Truck_Opti/.env.staging.users'
const PORT = 5197
const APP = `http://localhost:${PORT}`
const EVIDENCE = join(REPO, 'evidence', 'staging', 'journey')
const TODAY = new Date().toISOString().slice(0, 10)
const NAV_TIMEOUT = 60000
const STEP_TIMEOUT = 30000
const STEP_HARD_LIMIT = 150000 // watchdog: a hung step becomes a FAIL, never a frozen run
// Accepted HTTP >= 400 answers from the Supabase host: { method, path, status }. Empty: every one is a FAIL.
const EXPECTED_HTTP = []
const ERROR_TEXT = /Something went wrong|Unexpected error|Application error|You do not have access|could not load|failed to load/i
const DENIED_TEXT = /not authori[sz]ed|do not have access|does not have access|permission denied|access denied|forbidden|don'?t have permission|permission to/i

let SECRETS = []
let SUPA_HOST = ''
let viteChild = null
const steps = []
const httpLog = [] // { method, path, status, failed } for the Supabase host only
const counts = { PASS: 0, FAIL: 0, SKIP: 0 }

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
  const env = parseEnvFile(PRIMARY_ENV)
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
  const users = parseEnvFile(PRIMARY_USERS)
  const who = (role) => ({ email: users[`SMOKE_${role}_EMAIL`] ?? '', password: users[`SMOKE_${role}_PASSWORD`] ?? '' })
  const roles = { owner: who('OWNER'), staff: who('STAFF'), driver: who('DRIVER'), admin: who('ADMIN') }
  for (const [name, r] of Object.entries(roles)) {
    if (!r.email || !r.password) throw new Error(`SMOKE_${name.toUpperCase()}_EMAIL or _PASSWORD is missing`)
  }
  return { url, anon, host, roles }
}

/** Never let a secret reach stdout or the JSON report. */
function redact(s) {
  let t = String(s ?? '')
  for (const v of SECRETS) if (v && v.length >= 6) t = t.split(v).join('[redacted]')
  return t.replace(/\s+/g, ' ').trim()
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

/** CSV built from the real template in frontend/src/lib/orderImport.ts (header plus the template's own rows). */
function csvFromTemplate() {
  const src = readFileSync(join(REPO, 'frontend', 'src', 'lib', 'orderImport.ts'), 'utf8')
  const header = /'(client_order_ref,[^']+)'/.exec(src)?.[1]
  const rows = [...src.matchAll(/'(SO-\d+,[^']+)'/g)].map((m) => m[1]).slice(0, 2)
  if (!header || rows.length === 0) throw new Error('CSV template not found in frontend/src/lib/orderImport.ts')
  return [header, ...rows].join('\n') + '\n'
}

/** The 'More' sheet labels are read from the layout source so the check cannot drift. */
function moreLabelsFromLayout() {
  const src = readFileSync(join(REPO, 'frontend', 'src', 'layouts', 'AgencyLayout.tsx'), 'utf8')
  const start = src.indexOf('const MORE_NAV')
  const end = src.indexOf('\n]', start)
  if (start < 0 || end < 0) throw new Error('MORE_NAV not found in AgencyLayout.tsx')
  return [...src.slice(start, end).matchAll(/label: '([^']+)'/g)].map((m) => m[1])
}

// ---------------------------------------------------------------------------------------------------------------
// browser helpers
// ---------------------------------------------------------------------------------------------------------------
function isExpected(n) {
  return EXPECTED_HTTP.some(
    (e) => e.status === n.status && (!e.method || e.method === n.method) && (!e.path || e.path === n.path),
  )
}

async function newCtx(browser, name, viewport) {
  const context = await browser.newContext({ viewport, locale: 'en-IN' })
  const page = await context.newPage()
  const ctx = { name, context, page, consoleErrors: [], pageErrors: [], dead: false }
  context.on('response', (r) => {
    try {
      const u = new URL(r.url())
      if (u.hostname === SUPA_HOST) httpLog.push({ method: r.request().method(), path: u.pathname, status: r.status(), failed: false })
    } catch {
      /* ignore malformed URLs */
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
  page.on('pageerror', (e) => ctx.pageErrors.push(redact(e.message).slice(0, 200)))
  page.on('console', (m) => {
    if (m.type() === 'error') ctx.consoleErrors.push(redact(m.text()).slice(0, 200))
  })
  return ctx
}

async function go(ctx, path) {
  for (let attempt = 1; ; attempt++) {
    try {
      await ctx.page.goto(`${APP}${path}`, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT })
      await ctx.page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {})
      return
    } catch (e) {
      // one retry, and only for a navigation timeout
      if (attempt >= 2 || e?.name !== 'TimeoutError') throw e
    }
  }
}

const bodyText = (ctx) => ctx.page.evaluate(() => document.body.innerText)

async function bodySnippet(ctx, n = 200) {
  try {
    return redact(await bodyText(ctx)).slice(0, n)
  } catch {
    return ''
  }
}

async function snap(ctx, id) {
  const file = `${id.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-${ctx.name}.png`
  await ctx.page.screenshot({ path: join(EVIDENCE, file), timeout: STEP_TIMEOUT })
  return file
}

/** First heading matching re (default selector h1, h2). Returns its text. */
async function heading(ctx, re, selector = 'h1, h2') {
  const loc = ctx.page.locator(`:is(${selector}):visible`).first()
  await loc.waitFor({ state: 'visible', timeout: STEP_TIMEOUT })
  const t = (await loc.innerText()).trim().replace(/\s+/g, ' ')
  if (re && !re.test(t)) throw new Error(`heading "${t.slice(0, 80)}" does not match ${re}`)
  return t
}

async function clean(ctx) {
  const body = await bodyText(ctx)
  const m = ERROR_TEXT.exec(body)
  if (m) {
    const near = body.slice(Math.max(0, m.index - 40), m.index + 100).replace(/\s+/g, ' ')
    throw new Error(`error text on page: "${near}"`)
  }
  return 'no error state'
}

async function noHScroll(ctx) {
  const r = await ctx.page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }))
  if (r.sw > r.iw) throw new Error(`horizontal scroll: scrollWidth ${r.sw} > innerWidth ${r.iw}`)
  return 'no horizontal scroll'
}

async function signIn(ctx, loginPath, who) {
  const p = ctx.page
  await go(ctx, loginPath)
  await p.getByPlaceholder('your@email.com or login ID').fill(who.email, { timeout: NAV_TIMEOUT })
  await p.getByPlaceholder('Enter your password').fill(who.password, { timeout: NAV_TIMEOUT })
  await p.getByRole('button', { name: /sign in with password/i }).click({ timeout: NAV_TIMEOUT })
  try {
    await p.waitForURL((u) => !/^\/(login|otp|auth)(\/|$)/.test(u.pathname), { timeout: NAV_TIMEOUT })
  } catch {
    throw new Error(`still on ${new URL(p.url()).pathname} after sign-in; page: "${await bodySnippet(ctx, 160)}"`)
  }
  await p.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {})
  return new URL(p.url()).pathname
}

// ---------------------------------------------------------------------------------------------------------------
// step runner (mirrors journey.browser.mjs: do, assert a visible outcome, screenshot; the run continues)
// ---------------------------------------------------------------------------------------------------------------
function emit(entry) {
  steps.push(entry)
  counts[entry.status] += 1
  const detail = entry.detail ? ` (${entry.detail})` : ''
  console.log(`${entry.status} ${entry.id} ${entry.description}${detail}`)
}

async function step(id, description, ctx, fn, opts = {}) {
  const entry = { id, role: ctx.name, description, status: 'PASS', detail: '', screenshot: null, ms: 0, http_errors: [] }
  if (ctx.dead) {
    entry.status = 'SKIP'
    entry.detail = 'sign-in failed for this role'
    return emit(entry)
  }
  const t0 = Date.now()
  const httpMark = httpLog.length
  const pageErrMark = ctx.pageErrors.length
  const consoleMark = ctx.consoleErrors.length
  try {
    const d = await Promise.race([
      fn(),
      new Promise((_, rej) => setTimeout(() => rej(new Error(`step exceeded ${STEP_HARD_LIMIT / 1000} s`)), STEP_HARD_LIMIT)),
    ])
    if (typeof d === 'string') entry.detail = d
  } catch (e) {
    entry.status = 'FAIL'
    entry.detail = redact(String(e?.message ?? e).split('\n')[0]).slice(0, 260)
    if (opts.signIn) ctx.dead = true
  }
  const bad = httpLog.slice(httpMark).filter((n) => (n.status >= 400 || n.failed) && !isExpected(n))
  if (bad.length) {
    entry.status = 'FAIL'
    entry.http_errors = bad.map((n) => (n.failed ? `request failed ${n.method} ${n.path}` : `HTTP ${n.status} ${n.method} ${n.path}`))
    entry.detail = [entry.detail, entry.http_errors.slice(0, 4).join(', ')].filter(Boolean).join('; ')
  }
  const pageErrs = ctx.pageErrors.slice(pageErrMark)
  if (pageErrs.length) {
    entry.status = 'FAIL'
    entry.detail = [entry.detail, `uncaught page error: ${pageErrs[0]}`].filter(Boolean).join('; ')
  }
  entry.console_errors = ctx.consoleErrors.length - consoleMark
  entry.page_errors = pageErrs.length
  if (entry.status === 'FAIL' && ctx.page && !ctx.page.isClosed() && !/\/login/.test(ctx.page.url())) {
    const snippet = await bodySnippet(ctx, 180)
    if (snippet) entry.detail = `${entry.detail}; page: "${snippet}"`
  }
  if (opts.shot !== false && ctx.page && !ctx.page.isClosed() && !/\/login/.test(ctx.page.url())) {
    try {
      entry.screenshot = await snap(ctx, id)
    } catch (e) {
      entry.detail = `${entry.detail}; screenshot failed`.trim()
    }
  }
  entry.ms = Date.now() - t0
  return emit(entry)
}

/** Page check: navigate, heading matches, no error state, plus optional extra assertions. */
function pageCheck(id, description, ctx, path, re, extra, selector = 'h1') {
  return step(id, description, ctx, async () => {
    await go(ctx, path)
    const h = await heading(ctx, re, selector)
    const c = await clean(ctx)
    const x = extra ? await extra(ctx) : ''
    return [`heading "${h.slice(0, 60)}"`, c, x].filter(Boolean).join('; ')
  })
}

/** Phone check: heading of any level, no error state, no horizontal scroll at the current viewport. */
function mobilePage(id, description, ctx, path, extra) {
  return step(id, description, ctx, async () => {
    await go(ctx, path)
    const h = await heading(ctx, null)
    const c = await clean(ctx)
    const s = await noHScroll(ctx)
    const x = extra ? await extra(ctx) : ''
    return [`heading "${h.slice(0, 60)}"`, c, s, x].filter(Boolean).join('; ')
  })
}

/** Wrong role: the route must redirect away, or show a denial message on the page. */
function refused(id, description, ctx, path) {
  return step(id, description, ctx, async () => {
    await go(ctx, path)
    await ctx.page.waitForTimeout(1500)
    const p = new URL(ctx.page.url()).pathname
    const body = await bodyText(ctx)
    if (p.startsWith(path) && !DENIED_TEXT.test(body)) throw new Error(`stayed on ${p} with no denial message`)
    return p.startsWith(path) ? `denial message shown on ${path}` : `redirected to ${p}`
  })
}

// ---------------------------------------------------------------------------------------------------------------
// journey
// ---------------------------------------------------------------------------------------------------------------
async function runOwner(browser, inputs) {
  const ctx = await newCtx(browser, 'owner', { width: 1366, height: 850 })
  try {
    await step(
      'owner.01',
      'sign in as the agency owner through the login form',
      ctx,
      async () => {
        const landed = await signIn(ctx, '/login?mode=agency', inputs.roles.owner)
        ctx.lastShot = await snap(ctx, 'owner.01')
        return `landed on ${landed}`
      },
      { signIn: true, shot: false },
    )
    await pageCheck('owner.02', 'agency dashboard: greeting heading, KPI figures, no error state', ctx, '/agency/dashboard', null, async (c) => {
      const body = await bodyText(c)
      const figures = (body.match(/₹|\b\d[\d,.]*\b/g) ?? []).length
      if (figures < 3) throw new Error(`only ${figures} figure(s) on the dashboard, expected KPI values`)
      return `${figures} figures`
    })
    await pageCheck('owner.03', 'fleet: heading and vehicles list visible', ctx, '/agency/fleet', /Fleet Management/, async (c) => {
      const n = await c.page.getByTestId('fleet-vehicle-card').count()
      if (n < 1) throw new Error('no vehicle cards rendered')
      return `${n} vehicle card(s)`
    })
    await pageCheck('owner.04', 'drivers page', ctx, '/agency/drivers', /Drivers/)
    await pageCheck('owner.05', 'jobs page', ctx, '/agency/jobs', /Jobs/)
    await pageCheck('owner.06', 'billing (earnings summary) page', ctx, '/agency/billing', /Earnings summary/)
    await pageCheck('owner.07', 'clients page', ctx, '/agency/clients', /Clients/)
    await step('owner.08', 'order import: upload the template-shaped CSV, review table appears (NOT saved)', ctx, async () => {
      await go(ctx, '/agency/orders/import')
      await heading(ctx, null)
      const agreement = ctx.page.locator('#import-agreement')
      const options = await agreement.locator('option').evaluateAll((os) => os.map((o) => o.value).filter(Boolean))
      if (options.length === 0) throw new Error('no client agreement to import against; add one on the Clients page')
      await agreement.selectOption(options[0], { timeout: STEP_TIMEOUT })
      const input = ctx.page.locator('input[type="file"][accept*="csv"]').first()
      await input.setInputFiles({ name: 'hosted-journey-orders.csv', mimeType: 'text/csv', buffer: Buffer.from(csvFromTemplate(), 'utf8') })
      await ctx.page.getByTestId('order-import-preview').waitFor({ state: 'visible', timeout: STEP_TIMEOUT })
      const rows = await ctx.page.getByRole('list', { name: 'Row review' }).locator('li').count()
      await clean(ctx)
      return `review table visible with ${rows} row(s); the import was not saved`
    })
    await pageCheck('owner.09', 'consignments page', ctx, '/agency/consignments', /Consignments/)
    await pageCheck('owner.10', 'invoices page', ctx, '/agency/invoices', /Freight invoices/)
    await pageCheck('owner.11', 'expenses page', ctx, '/agency/expenses', /Expenses, fuel and maintenance/)
    await pageCheck('owner.12', 'payroll page', ctx, '/agency/payroll', /Driver payroll/)
    await pageCheck('owner.13', 'tracking page', ctx, '/agency/tracking', /Trip tracking/)
    await pageCheck('owner.14', 'team and access page', ctx, '/agency/team', /Team & Access/)
    await step('owner.15', 'subscription: plan state, usage meters, no invoice error text', ctx, async () => {
      await go(ctx, '/subscription')
      const h = await heading(ctx, null)
      const body = await bodyText(ctx)
      if (!/Usage against your plan|No plan yet|Current plan|Your plan/.test(body)) throw new Error('no plan or usage section on the subscription page')
      const inv = /invoice[^\n]{0,60}(error|failed|could not)/i.exec(body)
      if (inv) throw new Error(`invoice error text: "${redact(inv[0])}"`)
      const c = await clean(ctx)
      const meters = await ctx.page.locator('[role="progressbar"], meter, progress').count()
      return `heading "${h.slice(0, 60)}"; ${meters} usage meter(s); ${c}`
    })
    await step('owner.16', 'More sheet at 375x812 lists every menu item and each link is present', ctx, async () => {
      const labels = moreLabelsFromLayout()
      await ctx.page.setViewportSize({ width: 375, height: 812 })
      await go(ctx, '/agency/fleet')
      await ctx.page.locator('button[aria-haspopup="dialog"]:visible').first().click({ timeout: STEP_TIMEOUT })
      const dialog = ctx.page.getByRole('dialog', { name: 'More agency pages' })
      await dialog.waitFor({ state: 'visible', timeout: STEP_TIMEOUT })
      const missing = []
      for (const label of labels) {
        const link = dialog.getByRole('link', { name: label, exact: true })
        if ((await link.count()) === 0) missing.push(label)
      }
      if (missing.length) throw new Error(`More sheet is missing: ${missing.join(', ')}`)
      return `${labels.length} of ${labels.length} menu items reachable`
    })
  } finally {
    await ctx.context.close().catch(() => {})
  }
}

async function runStaff(browser, inputs) {
  const ctx = await newCtx(browser, 'staff', { width: 1366, height: 850 })
  try {
    await step(
      'staff.01',
      'sign in as the staff viewer through the login form',
      ctx,
      async () => {
        const landed = await signIn(ctx, '/login', inputs.roles.staff)
        return `landed on ${landed}`
      },
      { signIn: true, shot: false },
    )
    await refused('staff.02', 'wrong role: staff user cannot open /admin', ctx, '/admin')
  } finally {
    await ctx.context.close().catch(() => {})
  }
}

async function runDriver(browser, inputs) {
  const ctx = await newCtx(browser, 'driver', { width: 375, height: 812 })
  try {
    await step(
      'driver.01',
      'sign in as the driver through the login form (375x812)',
      ctx,
      async () => {
        const landed = await signIn(ctx, '/login', inputs.roles.driver)
        return `landed on ${landed}`
      },
      { signIn: true, shot: false },
    )
    await mobilePage('driver.02', 'driver dashboard (mobile)', ctx, '/driver/dashboard')
    await mobilePage('driver.03', 'driver earnings (mobile)', ctx, '/driver/earnings')
    await mobilePage('driver.04', 'driver history (mobile)', ctx, '/driver/history')
    await mobilePage('driver.05', 'driver KYC: document list renders (mobile)', ctx, '/driver/kyc', async (c) => {
      const body = await bodyText(c)
      if (!/document|licen[cs]e|aadhaar|\bPAN\b|upload/i.test(body)) throw new Error('no document entries text on the KYC page')
      return 'document entries shown'
    })
    await mobilePage('driver.06', 'driver profile (mobile)', ctx, '/driver/profile')
    await refused('driver.07', 'wrong role: driver cannot open /agency/dashboard', ctx, '/agency/dashboard')
  } finally {
    await ctx.context.close().catch(() => {})
  }
}

async function runAdmin(browser, inputs) {
  const ctx = await newCtx(browser, 'admin', { width: 1366, height: 850 })
  try {
    await step(
      'admin.01',
      'sign in as the platform admin through the login form',
      ctx,
      async () => {
        const landed = await signIn(ctx, '/login', inputs.roles.admin)
        return `landed on ${landed}`
      },
      { signIn: true, shot: false },
    )
    const pages = [
      ['admin.02', '/admin', 'admin dashboard'],
      ['admin.03', '/admin/agencies', 'admin agencies'],
      ['admin.04', '/admin/users', 'admin users'],
      ['admin.05', '/admin/drivers', 'admin drivers'],
      ['admin.06', '/admin/subscriptions', 'admin subscriptions'],
      ['admin.07', '/admin/payouts', 'admin payouts'],
      ['admin.08', '/admin/contact', 'admin contact'],
      ['admin.09', '/admin/billing-ops', 'admin billing ops'],
    ]
    for (const [id, path, label] of pages) {
      await pageCheck(id, `${label} page`, ctx, path, null, null, 'h1, h2, h3')
    }
    await step('admin.10', 'billing settings: "Registered under GST" switch visible and OFF (not changed)', ctx, async () => {
      await go(ctx, '/admin/billing-settings')
      await heading(ctx, null, 'h1, h2, h3')
      const sw = ctx.page.getByRole('switch', { name: /Registered under GST/ }).first()
      await sw.waitFor({ state: 'visible', timeout: STEP_TIMEOUT })
      if (await sw.isChecked()) throw new Error('the GST switch is ON; this journey expects it OFF and never changes it')
      return 'switch visible and OFF'
    })
  } finally {
    await ctx.context.close().catch(() => {})
  }
}

async function runPublic(browser) {
  const ctx = await newCtx(browser, 'public', { width: 1366, height: 850 })
  try {
    await step('public.01', 'home page loads without an error state', ctx, async () => {
      await go(ctx, '/')
      const h = await heading(ctx, null, 'h1, h2')
      return [`heading "${h.slice(0, 60)}"`, await clean(ctx)].join('; ')
    })
    await step('public.02', 'pricing: plan cards and "No GST charged" wording (seller unregistered)', ctx, async () => {
      await go(ctx, '/pricing')
      await heading(ctx, null, 'h1, h2')
      await clean(ctx)
      const body = await bodyText(ctx)
      const rupees = (body.match(/₹/g) ?? []).length
      if (rupees < 1) throw new Error('no plan prices (₹) found on the pricing page')
      if (!/No GST charged/.test(body)) throw new Error('"No GST charged" wording not shown')
      return `${rupees} price mark(s); "No GST charged" shown`
    })
    await step('public.03', 'contact: email only, no tel: links', ctx, async () => {
      await go(ctx, '/contact')
      await heading(ctx, null, 'h1, h2')
      await clean(ctx)
      const tel = await ctx.page.locator('a[href^="tel:"]').count()
      const mail = await ctx.page.locator('a[href^="mailto:"]').count()
      if (tel > 0) throw new Error(`${tel} tel: link(s) on the contact page`)
      if (mail < 1) throw new Error('no mailto: link on the contact page')
      return `${mail} mailto link(s), 0 tel links`
    })
    await step('public.04', 'terms: refund rule text present', ctx, async () => {
      await go(ctx, '/terms')
      await heading(ctx, null, 'h1, h2')
      const body = await bodyText(ctx)
      if (!/within 7 days/.test(body)) throw new Error('7-day refund rule text not found')
      if (!/Renewals are not refundable/.test(body)) throw new Error('renewal non-refundable text not found')
      return 'refund rule text present'
    })
    await step('public.05', 'login page shows the password sign-in form', ctx, async () => {
      await go(ctx, '/login')
      await ctx.page.getByPlaceholder('your@email.com or login ID').waitFor({ state: 'visible', timeout: STEP_TIMEOUT })
      return 'login form visible (no values typed)'
    }, { shot: true })
  } finally {
    await ctx.context.close().catch(() => {})
  }
}

// ---------------------------------------------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------------------------------------------
function writeReport(started) {
  const report = {
    date: TODAY,
    environment: 'hosted staging (Supabase project ref ' + REF + ')',
    started,
    finished: new Date().toISOString(),
    counts,
    expected_http: EXPECTED_HTTP,
    steps: steps.map((s) => ({
      id: s.id,
      role: s.role,
      description: s.description,
      status: s.status,
      detail: s.detail,
      ms: s.ms,
      screenshot: s.screenshot,
      console_errors: s.console_errors ?? 0,
      page_errors: s.page_errors ?? 0,
      http_errors: s.http_errors,
    })),
  }
  mkdirSync(EVIDENCE, { recursive: true })
  writeFileSync(join(EVIDENCE, `hosted-journey-${TODAY}.json`), JSON.stringify(report, null, 2) + '\n')
}

async function main() {
  const started = new Date().toISOString()
  mkdirSync(EVIDENCE, { recursive: true })
  let browser = null
  try {
    const inputs = loadInputs()
    SUPA_HOST = inputs.host
    SECRETS = [inputs.anon, ...Object.values(inputs.roles).map((r) => r.password)]
    const labels = moreLabelsFromLayout()
    if (labels.length === 0) throw new Error('no More menu items found')

    viteChild = startVite(inputs)
    await waitHttp(APP, 150000, () => viteChild !== null && viteChild.exitCode === null)

    const { chromium } = await import('playwright')
    browser = await chromium.launch({ headless: true })

    await runOwner(browser, inputs)
    await runStaff(browser, inputs)
    await runDriver(browser, inputs)
    await runAdmin(browser, inputs)
    await runPublic(browser)
  } catch (e) {
    console.log(`FAIL setup ${redact(e?.message ?? e).split('\n')[0].slice(0, 260)}`)
    counts.FAIL += 1
  } finally {
    if (browser) await browser.close().catch(() => {})
    killVite()
    writeReport(started)
  }
  console.log(`TOTAL PASS ${counts.PASS} FAIL ${counts.FAIL} SKIP ${counts.SKIP}`)
  process.exitCode = counts.FAIL > 0 ? 1 : 0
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
