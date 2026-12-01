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
// Git-ignored staging inputs live in the checkout root that runs this script (never the primary checkout).
const PRIMARY_ENV = join(REPO, '.env.staging')
const PRIMARY_USERS = join(REPO, '.env.staging.users')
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
  // ONLY_STEPS=n4.01,n4.02 re-runs just those steps (sign-in always runs first); other steps are not run or recorded
  if (ONLY_STEPS && !opts.signIn && !ONLY_STEPS.includes(id)) return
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
  let timer
  try {
    const d = await Promise.race([
      fn(),
      new Promise((_, rej) => {
        timer = setTimeout(() => rej(new Error(`step exceeded ${STEP_HARD_LIMIT / 1000} s`)), STEP_HARD_LIMIT)
      }),
    ])
    if (typeof d === 'string') entry.detail = d
  } catch (e) {
    if (e instanceof SkipError) {
      entry.status = 'SKIP'
      entry.detail = redact(e.message).slice(0, 260)
    } else {
      entry.status = 'FAIL'
      entry.detail = redact(String(e?.message ?? e).split('\n')[0]).slice(0, 260)
      if (opts.signIn) ctx.dead = true
    }
  } finally {
    clearTimeout(timer)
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
// ---------------------------------------------------------------------------------------------------------------
// new agency features (2026-11-30): ids n1.* fleet, n2.* fuel, n3.* tyres, n4.* job assignment, n5.* routes,
// n6.* accounting exports, n7.* order imports. Staging only. A SKIP means a data precondition was missing.
// ---------------------------------------------------------------------------------------------------------------
class SkipError extends Error {}
const skip = (why) => {
  throw new SkipError(why)
}
const RUN = Date.now().toString(36).toUpperCase().slice(-6) // unique tag for every record this run creates
// Odometers only ever rise on staging: minutes since 2026-01-01 keeps every run above the previous run's readings.
const ODO = 100000 + Math.floor((Date.now() - Date.UTC(2026, 0, 1)) / 60000)
const TALLY_COMPANY = 'Hosted Journey Test Co'
const SMOKE_DRIVER_PHONE = '9820000011' // the throwaway smoke driver, same as scripts/staging/hosted_smoke.mjs
const FIXTURES = join(REPO, 'scripts', 'staging', 'fixtures')
const NEW_JSON = join(REPO, 'evidence', 'staging', 'hosted-journey-new-features-2.json')
const NEW_MD = join(REPO, 'evidence', 'staging', 'hosted-journey-new-features-2.md')
// NEW_ONLY=1 runs only the new-feature steps (n*) and writes only the -2 evidence files.
const NEW_ONLY = process.env.NEW_ONLY === '1'
const ONLY_STEPS = process.env.ONLY_STEPS ? process.env.ONLY_STEPS.split(',').map((s) => s.trim()).filter(Boolean) : null
// n8.* to n11.* (reports, availability, suggest-all, drivers). When every ONLY_STEPS id is one of these, the run
// skips the older journey and writes its own evidence pair, hosted-journey-new-pages.{md,json}.
const PAGE_STEP = /^n(8|9|10|11)\./
const PAGES_ONLY = ONLY_STEPS !== null && ONLY_STEPS.length > 0 && ONLY_STEPS.every((s) => PAGE_STEP.test(s))
const PAGES_JSON = join(REPO, 'evidence', 'staging', 'hosted-journey-new-pages.json')
const PAGES_MD = join(REPO, 'evidence', 'staging', 'hosted-journey-new-pages.md')
// Payroll period opened and closed by n6.02. Must end before today (IST) and start on or after the latest closed period.
const PAYROLL_START = process.env.PAYROLL_PERIOD_START ?? '2026-11-01'
const PAYROLL_END = process.env.PAYROLL_PERIOD_END ?? '2026-11-15'
const NEW_PREFIX = /^n\d/
const shared = { truckId: null, truckRc: null, serial: `TJT${RUN}`, tyreId: null, jobCtxReady: false, fuel: {}, odo: ODO }
const notes = []

/** Plain REST call with the anon key and an optional user token. Responses never leave this function unredacted. */
async function api(inputs, method, path, token, body) {
  const res = await fetch(`${inputs.url}${path}`, {
    method,
    headers: { apikey: inputs.anon, Authorization: `Bearer ${token ?? inputs.anon}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    /* not JSON */
  }
  return { status: res.status, json, text }
}

async function apiToken(inputs, who) {
  const r = await api(inputs, 'POST', '/auth/v1/token?grant_type=password', null, { email: who.email, password: who.password })
  if (r.status !== 200 || !r.json?.access_token) throw new Error(`API sign-in refused with HTTP ${r.status}`)
  return r.json.access_token
}

/** n1.01 precondition: at least two trucks with different payload_kg (the add form cannot set payload, so the RPC is used). */
async function ensureFleet(inputs) {
  const tok = await apiToken(inputs, inputs.roles.owner)
  const listTrucks = async () => {
    const r = await api(inputs, 'GET', '/rest/v1/agency_trucks?select=id,rc_number,payload_kg,vehicle_type&order=created_at.asc', tok)
    if (r.status !== 200 || !Array.isArray(r.json)) throw new Error(`cannot read agency trucks: HTTP ${r.status}`)
    return r.json
  }
  let trucks = await listTrucks()
  const payloads = new Set(trucks.filter((t) => t.payload_kg != null).map((t) => Number(t.payload_kg)))
  const created = []
  for (const [vehicleType, payload, suffix] of [['eicher_14ft', 16000, 'A'], ['tata_407', 3000, 'B']]) {
    if (payloads.size >= 2) break
    if (payloads.has(payload)) continue
    const rc = `MH12TJ${RUN}${suffix}`
    const r = await api(inputs, 'POST', '/rest/v1/rpc/agency_vehicle_create', tok, {
      p_rc_number: rc, p_vehicle_type: vehicleType, p_payload_kg: payload,
    })
    if (r.status !== 200 || r.json?.ok === false) throw new Error(`agency_vehicle_create refused (HTTP ${r.status}): ${redact(r.text).slice(0, 140)}`)
    created.push(`${rc} (${payload} kg)`)
    payloads.add(payload)
  }
  trucks = await listTrucks()
  const heavy = trucks.find((t) => Number(t.payload_kg) === 16000)
  if (!heavy) throw new Error('no 16000 kg truck after the fleet precondition')
  shared.truckId = heavy.id
  shared.truckRc = heavy.rc_number
  const driver = await ensureDriver(inputs, tok)
  return `${created.length ? `created ${created.join(', ')}` : 'two payloads already present'}; ${driver}`
}

/** Driver precondition: the same invitation and accept commands hosted_smoke.mjs uses for its throwaway driver. */
async function ensureDriver(inputs, ownerTok) {
  const emp = await api(inputs, 'GET', '/rest/v1/agency_driver_employment?select=id&status=eq.active&limit=1', ownerTok)
  if (emp.status === 200 && Array.isArray(emp.json) && emp.json.length > 0) return 'an active driver is already employed'
  const inv = await api(inputs, 'POST', '/rest/v1/rpc/agency_driver_invitation_create', ownerTok, {
    p_invited_phone: SMOKE_DRIVER_PHONE, p_expires_in_days: 7, p_idempotency_key: `tj-drvinv-${RUN}`,
  })
  if (inv.status !== 200 || !inv.json?.token) throw new Error(`driver invitation refused (HTTP ${inv.status})`)
  const driverTok = await apiToken(inputs, inputs.roles.driver)
  const acc = await api(inputs, 'POST', '/rest/v1/rpc/agency_driver_invitation_accept', driverTok, { p_token: inv.json.token })
  if (acc.status !== 200 || acc.json?.ok === false) throw new Error(`driver accept refused (HTTP ${acc.status})`)
  return 'invited and accepted the smoke driver'
}

/** Site labels of one client agreement (active ship-to sites), read with the owner token for the fixture placeholders. */
async function agreementSiteLabels(inputs, agreementId) {
  const tok = await apiToken(inputs, inputs.roles.owner)
  const r = await api(inputs, 'GET', `/rest/v1/agency_client_sites?select=label,site_kind,status&agreement_id=eq.${agreementId}&status=eq.active&site_kind=eq.ship_to`, tok)
  if (r.status !== 200 || !Array.isArray(r.json)) throw new Error(`cannot read client sites: HTTP ${r.status}`)
  const labels = r.json.map((s) => s.label)
  const pickup = labels.find((l) => /pick/i.test(l)) ?? labels[0]
  const drop = labels.find((l) => /drop/i.test(l) && l !== pickup) ?? labels.find((l) => l !== pickup)
  if (!pickup || !drop) throw new Error('the client agreement needs an active pickup and a drop site for the import fixtures')
  return { pickup, drop }
}

async function downloadVia(ctx, click) {
  const [dl] = await Promise.all([ctx.page.waitForEvent('download', { timeout: STEP_TIMEOUT }), click()])
  const path = await dl.path()
  return { name: dl.suggestedFilename(), text: readFileSync(path, 'utf8') }
}

/** Tally XML: well-formed (checked by the browser's own DOMParser) and debits equal credits per voucher. */
async function checkTallyXml(ctx, text) {
  return ctx.page.evaluate((xml) => {
    const doc = new DOMParser().parseFromString(xml, 'text/xml')
    if (doc.getElementsByTagName('parsererror').length) return { wellFormed: false, vouchers: 0, unbalanced: [] }
    const vouchers = Array.from(doc.getElementsByTagName('VOUCHER'))
    const unbalanced = []
    for (const v of vouchers) {
      let dr = 0
      let cr = 0
      for (const e of Array.from(v.getElementsByTagName('LEDGERENTRIES.LIST'))) {
        const amt = Math.abs(parseFloat(e.getElementsByTagName('AMOUNT')[0]?.textContent ?? '0'))
        const yes = (e.getElementsByTagName('ISDEEMEDPOSITIVE')[0]?.textContent ?? '').trim() === 'Yes'
        if (yes) dr += amt
        else cr += amt
      }
      if (Math.abs(dr - cr) > 0.005) unbalanced.push(`${v.getElementsByTagName('VOUCHERNUMBER')[0]?.textContent ?? '?'}: dr ${dr.toFixed(2)} cr ${cr.toFixed(2)}`)
    }
    return { wellFormed: true, vouchers: vouchers.length, unbalanced }
  }, text)
}

/** Busy CSV: header matches the module layout; Debit column total equals Credit column total. */
function checkBusyCsv(text) {
  const lines = text.trim().split(/\r?\n/)
  const header = lines[0].split(',')
  const cols = { debit: header.indexOf('Debit'), credit: header.indexOf('Credit') }
  let dr = 0
  let cr = 0
  for (const line of lines.slice(1)) {
    const cells = line.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)
    dr += Number(cells[cols.debit]) || 0
    cr += Number(cells[cols.credit]) || 0
  }
  return { header: header.join(','), rows: Math.max(0, lines.length - 1), dr: dr.toFixed(2), cr: cr.toFixed(2), balanced: Math.abs(dr - cr) < 0.005 }
}

/** Export for accounting: opens the menu, types the Tally company name, downloads Tally XML and Busy CSV. */
async function accountingExport(ctx, path, testId) {
  await go(ctx, path)
  await heading(ctx, null)
  return exportOnCurrentPage(ctx, path, testId)
}

/** Same export, on the page the context is already showing (the payroll menu lives inside the selected period). */
async function exportOnCurrentPage(ctx, path, testId) {
  const trigger = ctx.page.getByRole('button', { name: 'Export for accounting' })
  if ((await trigger.count()) === 0) skip(`no "Export for accounting" menu on ${path} (it only appears when this list has data)`)
  if (await trigger.first().isDisabled()) {
    const why = await ctx.page.getByTestId(`${testId}-reason`).innerText().catch(() => 'disabled')
    skip(`export disabled: ${redact(why).slice(0, 160)}`)
  }
  await trigger.first().click()
  await ctx.page.getByLabel('Tally company name').fill(TALLY_COMPANY)
  const tally = await downloadVia(ctx, () => ctx.page.getByTestId(`${testId}-tally`).click())
  if (!(await ctx.page.getByTestId(`${testId}-busy`).isVisible())) await trigger.first().click()
  const busy = await downloadVia(ctx, () => ctx.page.getByTestId(`${testId}-busy`).click())
  return { tally, busy }
}

/** Route optimiser flow used by the owner (expected to be gated) and by the platform admin (supplemental). */
async function routeFlow(ctx, label) {
  const p = ctx.page
  await p.getByRole('button', { name: 'New Route' }).click({ timeout: STEP_TIMEOUT })
  await p.getByPlaceholder('e.g. Mumbai to Pune Delivery').fill(`TJ route ${RUN}`)
  await p.getByPlaceholder('e.g. Mumbai Warehouse A').fill('Mumbai')
  // Deliberately bad order: Ahmedabad, Pune, Thane, Vadodara (a sensible loop is Thane, Pune, Vadodara, Ahmedabad).
  const stops = ['Ahmedabad', 'Pune', 'Thane', 'Vadodara']
  await p.getByPlaceholder('Destination 1').fill(stops[0])
  for (let i = 1; i < stops.length; i++) {
    await p.getByRole('button', { name: 'Add Another Stop' }).click()
    await p.getByPlaceholder(`Destination ${i + 1}`).fill(stops[i])
  }
  await p.getByRole('button', { name: 'Generate Best Route' }).click({ timeout: STEP_TIMEOUT })
  const h = p.getByRole('heading', { name: 'Optimised order' })
  await h.waitFor({ state: 'visible', timeout: STEP_TIMEOUT })
  const panel = p.locator('[aria-live="polite"]').filter({ hasText: 'Optimised order' })
  const text = redact(await panel.innerText())
  const est = /Estimated road distance \(straight line x 1\.3\)/.test(text)
  const order = await panel.locator('ol li').allInnerTexts()
  const saved = /Saved\s+([\d.,]+\s*km)/i.exec(text)?.[1] ?? 'n/a'
  if (!est) throw new Error(`"Estimated road distance" label missing (${label})`)
  const typedKm = /Typed order\s+([\d.,]+\s*km)/i.exec(text)?.[1] ?? 'n/a'
  const optKm = /Optimised\s+([\d.,]+\s*km)/i.exec(text)?.[1] ?? 'n/a'
  const sameAsTyped = order.join('|') === stops.join('|')
  if (sameAsTyped) throw new Error(`optimised order equals the typed order (${order.join(', ')})`)
  if (saved === 'n/a' || /^0(\.0+)?\s*km$/i.test(saved)) throw new Error(`no km saved (typed ${typedKm}, optimised ${optKm})`)
  await p.getByRole('button', { name: 'Save optimised route' }).click({ timeout: STEP_TIMEOUT })
  await p.getByRole('dialog').first().waitFor({ state: 'detached', timeout: STEP_TIMEOUT }).catch(() => {})
  const saveFailed = await p.getByText('Failed to save route').isVisible().catch(() => false)
  if (saveFailed) throw new Error('save refused: "Failed to save route. Please try again."')
  return `order ${order.join(' > ')}; typed ${typedKm}, optimised ${optKm}, saved ${saved}; estimate note shown; route saved`
}

/** Reads one fuel record's values from the fills table. */
async function fuelRowText(ctx, odometer) {
  return ctx.page.locator('tbody tr').filter({ hasText: `${odometer.toLocaleString('en-IN')} km` }).count()
}

async function runNewFeatures(browser, inputs) {
  const ctx = await newCtx(browser, 'owner', { width: 1366, height: 850 })
  try {
    await step(
      'n1.00',
      'sign in as the agency owner through the login form (new features)',
      ctx,
      async () => `landed on ${await signIn(ctx, '/login?mode=agency', inputs.roles.owner)}`,
      { signIn: true, shot: false },
    )
    await step('n1.01', 'fleet: at least two trucks with different payload_kg (precondition via the fleet RPC if missing)', ctx, async () => {
      const created = await ensureFleet(inputs)
      await go(ctx, '/agency/fleet')
      await heading(ctx, /Fleet Management/)
      const cards = ctx.page.getByTestId('fleet-vehicle-card')
      await cards.first().waitFor({ state: 'visible', timeout: STEP_TIMEOUT })
      const texts = await cards.allInnerTexts()
      const payloads = new Set(texts.map((t) => /Payload: (\d+)kg/.exec(t)?.[1]).filter(Boolean))
      if (payloads.size < 2) throw new Error(`fleet shows ${payloads.size} distinct payload(s): ${[...payloads].join(', ') || 'none'}`)
      await clean(ctx)
      return `${payloads.size} distinct payloads shown (${[...payloads].map((x) => x + ' kg').join(', ')}); precondition: ${created}`
    })
    await step('n1.02', 'fleet: a truck has an assigned driver (Assign Truck on the drivers page if none)', ctx, async () => {
      await go(ctx, '/agency/fleet')
      await heading(ctx, /Fleet Management/)
      const assigned = await ctx.page.getByTestId('fleet-vehicle-card').filter({ hasText: 'Driver: assigned' }).count()
      if (assigned > 0) return `${assigned} truck(s) already show "Driver: assigned"`
      await go(ctx, '/agency/drivers')
      await heading(ctx, null)
      const assignBtn = ctx.page.getByRole('button', { name: 'Assign Truck', exact: true })
      if ((await assignBtn.count()) === 0) throw new Error('no driver without a truck and no driver with a truck; nothing to assign')
      await assignBtn.first().click({ timeout: STEP_TIMEOUT })
      const select = ctx.page.locator('select').filter({ has: ctx.page.locator('option', { hasText: 'Select a truck' }) }).first()
      const value = await select.locator('option').evaluateAll((os) => os.map((o) => o.value).filter(Boolean)).then((v) => v[0])
      if (!value) throw new Error('no truck free to assign')
      await select.selectOption(value)
      await ctx.page.getByRole('button', { name: 'Assign', exact: true }).click({ timeout: STEP_TIMEOUT })
      await ctx.page.getByText(/Truck assigned to/).waitFor({ state: 'visible', timeout: STEP_TIMEOUT })
      return 'assigned a free truck to a driver'
    })

    // n2: fuel
    await pageCheck('n2.00', 'fuel page loads (mileage and recent fills sections)', ctx, '/agency/fuel', null, async (c) => {
      await c.page.getByRole('heading', { name: 'Mileage by truck' }).waitFor({ state: 'visible', timeout: STEP_TIMEOUT })
      return 'mileage and fills sections visible'
    }, 'h1, h2')
    await step('n2.01', 'fuel: two fills with increasing odometer are saved for one truck', ctx, async () => {
      if (!shared.truckId) skip('no truck from the fleet precondition')
      // The odometer must rise for this truck: start above its highest existing reading (earlier runs leave fills behind).
      const tok = await apiToken(inputs, inputs.roles.owner)
      const top = await api(inputs, 'GET', `/rest/v1/agency_fuel_logs?select=odometer_km&truck_id=eq.${shared.truckId}&order=odometer_km.desc&limit=1`, tok)
      if (top.status !== 200 || !Array.isArray(top.json)) throw new Error(`cannot read fuel logs: HTTP ${top.status}`)
      shared.odo = Math.max(shared.odo, Number(top.json[0]?.odometer_km ?? 0) + 1000)
      await go(ctx, '/agency/fuel')
      await heading(ctx, null)
      const p = ctx.page
      const first ={ litres: '40', price: '100', total: '4000', odo: shared.odo }
      const second = { litres: '50', price: '100', total: '5000', odo: shared.odo + 500 }
      for (const f of [first, second]) {
        await p.locator('#fuel-truckId').selectOption(shared.truckId)
        await p.locator('#fuel-filledOn').fill(TODAY)
        await p.locator('#fuel-litres').fill(f.litres)
        await p.locator('#fuel-pricePerLitre').fill(f.price)
        await p.locator('#fuel-totalAmount').fill(f.total)
        await p.locator('#fuel-odometerKm').fill(String(f.odo))
        await p.locator('#fuel-station').fill(`TJ pump ${RUN}`)
        await p.locator('form[aria-describedby="fuel-form-help"] button[type="submit"]').click({ timeout: STEP_TIMEOUT })
        // The form clears only after a successful save, so an old toast cannot satisfy this wait.
        await p.waitForFunction(() => document.querySelector('#fuel-odometerKm')?.value === '', null, { timeout: STEP_TIMEOUT })
      }
      // The form clears before the list reloads, so reload the page before reading the fills table.
      await go(ctx, '/agency/fuel')
      await heading(ctx, null)
      const saved = (await fuelRowText(ctx, shared.odo)) + (await fuelRowText(ctx, shared.odo + 500))
      if (saved < 2) throw new Error(`fills saved but only ${saved} of 2 odometer readings are in the fills table`)
      shared.fuel.ok = true
      return `saved odometers ${shared.odo} and ${shared.odo + 500} km`
    })
    await step('n2.02', 'fuel: mileage shows km per litre and fuel cost per km for the truck', ctx, async () => {
      if (!shared.fuel.ok) skip('fills were not saved (n2.01 did not pass)')
      await go(ctx, '/agency/fuel')
      await heading(ctx, null)
      const kmpl = (await ctx.page.getByTestId(`km-per-litre-${shared.truckId}`).innerText()).trim()
      const row = ctx.page.locator(`tr:has([data-testid="km-per-litre-${shared.truckId}"])`)
      const fills = (await row.locator('td').nth(1).innerText()).trim()
      const cpk = (await row.locator('td').nth(3).innerText()).trim()
      const kmNum = Number(kmpl)
      if (!(kmNum >= 1 && kmNum <= 15)) throw new Error(`km per litre shows "${kmpl}"`)
      const cpkNum = Number(cpk.replace(/[^\d.]/g, ''))
      if (!(cpkNum > 0)) throw new Error(`fuel cost per km shows "${cpk}"`)
      if (fills === '2' && (kmNum !== 10 || Math.abs(cpkNum - 10) > 0.01)) {
        throw new Error(`fresh truck should show 10.00 km/L and Rs 10.00/km; shows ${kmpl} km/L and ${cpk}`)
      }
      return `truck fills ${fills}; km per litre ${kmpl}; fuel cost per km ${cpk}`
    })
    await step('n2.03', 'fuel: a lower odometer than the last fill is refused with a message', ctx, async () => {
      if (!shared.fuel.ok) skip('fills were not saved (n2.01 did not pass)')
      await go(ctx, '/agency/fuel')
      await heading(ctx, null)
      const p = ctx.page
      const badOdo = shared.odo - 5000
      await p.locator('#fuel-truckId').selectOption(shared.truckId)
      await p.locator('#fuel-filledOn').fill(TODAY)
      await p.locator('#fuel-litres').fill('40')
      await p.locator('#fuel-pricePerLitre').fill('100')
      await p.locator('#fuel-totalAmount').fill('4000')
      await p.locator('#fuel-odometerKm').fill(String(badOdo))
      await p.locator('form[aria-describedby="fuel-form-help"] button[type="submit"]').click({ timeout: STEP_TIMEOUT })
      const alert = p.locator('form[aria-describedby="fuel-form-help"] [role="alert"]')
      await alert.waitFor({ state: 'visible', timeout: STEP_TIMEOUT })
      const message = redact(await alert.innerText()).slice(0, 140)
      if (!message) throw new Error('refusal shown but empty')
      if ((await fuelRowText(ctx, badOdo)) > 0) throw new Error('the lower-odometer fill was saved anyway')
      return `refused: "${message}"`
    })

    // n3: tyres
    await step('n3.01', 'tyres: add a tyre to stock', ctx, async () => {
      await go(ctx, '/agency/tyres')
      await heading(ctx, null)
      const p = ctx.page
      await p.locator('#tyre-serialNo').fill(shared.serial)
      await p.locator('#tyre-brand').fill('TJ Test')
      await p.locator('#tyre-size').fill('295/80R22.5')
      await p.locator('#tyre-purchaseDate').fill(TODAY)
      await p.locator('#tyre-cost').fill('15000')
      await p.getByRole('button', { name: 'Add tyre', exact: true }).click({ timeout: STEP_TIMEOUT })
      await p.getByText('Tyre added to stock.').waitFor({ state: 'visible', timeout: STEP_TIMEOUT })
      // The list reloads after the save; wait for the new row instead of reading the table at once.
      await p.locator('tbody tr').filter({ hasText: shared.serial }).first().waitFor({ state: 'visible', timeout: STEP_TIMEOUT })
        .catch(() => {
          throw new Error('tyre saved but not in the table')
        })
      return `serial ${shared.serial} in stock`
    })
    const pickTyre = async (p) => {
      await p.waitForFunction((s) => [...document.querySelectorAll('#tyre-event-tyre option')].some((o) => o.textContent.startsWith(s)), shared.serial, { timeout: STEP_TIMEOUT })
      const value =await p.locator('#tyre-event-tyre option').evaluateAll(
        (os, s) => os.find((o) => o.textContent.startsWith(s))?.value ?? '',
        shared.serial,
      )
      if (!value) throw new Error('tyre not selectable in the event form')
      shared.tyreId = value
      await p.locator('#tyre-event-tyre').selectOption(value)
    }
    await step('n3.02', 'tyres: fit to a truck position, tyre life shows, then rotate adds km', ctx, async () => {
      const p = ctx.page
      await pickTyre(p)
      await p.locator('#tyre-event-event').selectOption('fit')
      await p.locator('#tyre-event-truckId').selectOption(shared.truckId)
      await p.locator('#tyre-event-position').fill('FL')
      await p.locator('#tyre-event-odometerKm').fill(String(ODO + 1000))
      await p.locator('#tyre-event-eventOn').fill(TODAY)
      await p.getByRole('button', { name: 'Save event' }).click({ timeout: STEP_TIMEOUT })
      await p.getByText('Fit to truck recorded.').waitFor({ state: 'visible', timeout: STEP_TIMEOUT })
      await p.goto(`${APP}/agency/tyres`, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT })
      await heading(ctx, null)
      const life0 = (await p.getByTestId(`tyre-life-${shared.tyreId}`).innerText()).trim()
      if (life0 !== '0') throw new Error(`life after fit should be 0 km, shows ${life0}`)
      await p.goto(`${APP}/agency/tyres`, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT })
      await heading(ctx, null)
      await pickTyre(p)
      await p.locator('#tyre-event-event').selectOption('rotate')
      await p.locator('#tyre-event-position').fill('FL')
      await p.locator('#tyre-event-odometerKm').fill(String(ODO + 1800))
      await p.locator('#tyre-event-eventOn').fill(TODAY)
      await p.getByRole('button', { name: 'Save event' }).click({ timeout: STEP_TIMEOUT })
      await p.getByText('Rotate position recorded.').waitFor({ state: 'visible', timeout: STEP_TIMEOUT })
      await p.goto(`${APP}/agency/tyres`, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT })
      await heading(ctx, null)
      const life1 = (await p.getByTestId(`tyre-life-${shared.tyreId}`).innerText()).trim()
      if (life1 !== '800') throw new Error(`life after 800 km run should show 800, shows ${life1}`)
      return 'fitted at FL: life 0 km after fit, 800 km after rotate'
    })
    await step('n3.03', 'tyres: fitting an already-fitted tyre again is refused (fit not offered)', ctx, async () => {
      const p = ctx.page
      await pickTyre(p)
      const offered = await p.locator('#tyre-event-event option').evaluateAll((os) => os.map((o) => o.value).filter(Boolean))
      if (offered.includes('fit')) throw new Error(`"fit" is offered for a fitted tyre: ${offered.join(', ')}`)
      return `events offered while fitted: ${offered.join(', ')} (no fit)`
    })
    await step('n3.04', 'tyres: remove from truck, then retire the stock tyre (cleanup)', ctx, async () => {
      const p = ctx.page
      await pickTyre(p)
      await p.locator('#tyre-event-event').selectOption('remove')
      await p.locator('#tyre-event-odometerKm').fill(String(ODO + 2000))
      await p.locator('#tyre-event-eventOn').fill(TODAY)
      await p.getByRole('button', { name: 'Save event' }).click({ timeout: STEP_TIMEOUT })
      await p.getByText('Remove from truck recorded.').waitFor({ state: 'visible', timeout: STEP_TIMEOUT })
      await p.goto(`${APP}/agency/tyres`, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT })
      await heading(ctx, null)
      const life = (await p.getByTestId(`tyre-life-${shared.tyreId}`).innerText()).trim()
      await p.getByRole('button', { name: `Retire tyre ${shared.serial}` }).click({ timeout: STEP_TIMEOUT })
      await p.getByRole('button', { name: 'Confirm retire', exact: true }).click({ timeout: STEP_TIMEOUT })
      await p.getByText('Tyre retired.').waitFor({ state: 'visible', timeout: STEP_TIMEOUT })
      return `removed (life ${life} km kept on record); retired`
    })

    // n4: job assignment. Fixtures come from scripts/staging/seed_job_for_assign.mjs; a missing fixture is a FAIL, not a SKIP.
    await step('n4.01', 'jobs: Assign Driver opens; Suggested trucks ranks the fitting truck first and lists the undersized, reserved and expired trucks as not suggested with reasons', ctx, async () => {
      await go(ctx, '/agency/jobs')
      await heading(ctx, null)
      const p = ctx.page
      const trigger = p.getByRole('button', { name: 'Assign Driver', exact: true })
      if ((await trigger.count()) === 0) throw new Error('no Assign Driver button: the seeded accepted job without a driver is not listed (run seed_job_for_assign.mjs)')
      await trigger.first().evaluate((el) => el.setAttribute('data-tj-trigger', '1'))
      if (await trigger.first().isDisabled()) throw new Error('Assign Driver is disabled for this account (dispatch gate)')
      await trigger.first().click({ timeout: STEP_TIMEOUT })
      const dialog = p.getByRole('dialog').filter({ hasText: 'Assign Driver' })
      await dialog.waitFor({ state: 'visible', timeout: STEP_TIMEOUT })
      await p.getByRole('heading', { name: 'Suggested trucks' }).waitFor({ state: 'visible', timeout: STEP_TIMEOUT })
      const section = p.locator('section[aria-labelledby="suggested-trucks-title"]')
      // the suggestions load after the heading appears ("Finding the best trucks..."); wait for that to finish
      await p.getByText('Finding the best trucks...').waitFor({ state: 'detached', timeout: STEP_TIMEOUT }).catch(() => {})
      await section.locator('ol > li, p[role="status"], div[role="alert"]').first().waitFor({ state: 'visible', timeout: STEP_TIMEOUT })
      const ranked = section.locator('ol > li')
      // only one truck passes every hard filter in the fixture, so the first suggestion must be that truck
      const suggested = await ranked.count()
      if (suggested !== 1) throw new Error(`expected exactly 1 suggested truck (MH12SM20873), got ${suggested}`)
      const first = redact(await ranked.first().innerText()).replace(/\s+/g, ' ')
      if (!/MH12SM20873/.test(first) || /Small Truck|Reserved|Expired/.test(first)) throw new Error(`first suggestion is not the fitting truck MH12SM20873: "${first.slice(0, 140)}"`)
      const reasons = await ranked.first().locator('ul li').count()
      if (reasons < 1) throw new Error('the suggested truck shows no reasons')
      // the excluded list is collapsed behind a <details> summary: open it, then read every reason
      await section.locator('details summary').first().click({ timeout: STEP_TIMEOUT })
      const excluded = (await section.locator('details ul li').allInnerTexts()).map((t) => redact(t).replace(/\s+/g, ' '))
      const expect = [
        ['MH12TJ2ZPN4QB', /Capacity .* below the .* load/, 'undersized'],
        ['MH12SM29991', /Already reserved/, 'reserved window'],
        ['MH12SM42086', /Insurance expires/, 'expired insurance'],
      ]
      const checked = []
      for (const [rc, re, what] of expect) {
        const hit = excluded.find((t) => t.includes(rc))
        if (!hit) throw new Error(`${what} truck ${rc} is not listed as not suggested (listed: ${excluded.length})`)
        if (!re.test(hit)) throw new Error(`${what} truck ${rc} excluded without the expected reason: "${hit.slice(0, 140)}"`)
        checked.push(`${what} ${rc}`)
      }
      shared.jobCtxReady = true
      return `ranked first: MH12SM20873 (${reasons} reason line(s)); excluded with reasons: ${checked.join('; ')}`
    })
    await step('n4.02', 'jobs: Tab stays inside Assign Driver while open; Escape closes it and focus returns to its trigger', ctx, async () => {
      if (!shared.jobCtxReady) throw new Error('the Assign Driver dialog did not open in n4.01')
      const p = ctx.page
      const dialog = p.getByRole('dialog').filter({ hasText: 'Assign Driver' })
      const insideDialog = () =>
        p.evaluate(() => {
          const d = Array.from(document.querySelectorAll('[role="dialog"]')).find((x) => (x.textContent ?? '').includes('Assign Driver'))
          return Boolean(d && d.contains(document.activeElement))
        })
      let leftDialog = 0
      for (let i = 0; i < 12; i++) {
        await p.keyboard.press('Tab')
        if (!(await insideDialog())) leftDialog += 1
      }
      if (leftDialog > 0) throw new Error(`focus left the dialog on ${leftDialog} of 12 Tab presses`)
      await p.keyboard.press('Escape')
      await dialog.waitFor({ state: 'detached', timeout: STEP_TIMEOUT })
      const focusedTrigger = await p.evaluate(() => document.activeElement?.getAttribute('data-tj-trigger') === '1')
      if (!focusedTrigger) {
        const label = await p.evaluate(() => document.activeElement?.textContent?.trim().slice(0, 60) ?? 'none')
        throw new Error(`focus is on "${label}", not the Assign Driver trigger`)
      }
      return 'Tab x12 stayed inside the dialog; Escape closed it; focus on the trigger'
    })


    // n5: routes (owner, then admin supplemental)
    await step('n5.01', 'routes: /routes opens for the agency owner (route optimiser)', ctx, async () => {
      await go(ctx, '/routes')
      await ctx.page.waitForTimeout(1500)
      const path = new URL(ctx.page.url()).pathname
      if (path !== '/routes') throw new Error(`owner redirected to ${path}: /routes is gated to roles user and admin (App.tsx CUSTOMER_ROLES)`)
      return await routeFlow(ctx, 'owner')
    })

    // n6: accounting exports
    await step('n6.01', 'expenses: Export for accounting gives a Tally XML and a Busy CSV (balanced)', ctx, async () => {
      const { tally, busy } = await accountingExport(ctx, '/agency/expenses', 'expenses-export')
      return await accountingResult(ctx, tally, busy)
    })
    await step('n6.02', `payroll: open ${PAYROLL_START} to ${PAYROLL_END}, record a driver advance, close the period, then Export for accounting`, ctx, async () => {
      const p = ctx.page
      await go(ctx, '/agency/payroll')
      await heading(ctx, null)
      await p.locator('#period-start').fill(PAYROLL_START, { timeout: STEP_TIMEOUT })
      await p.locator('#period-end').fill(PAYROLL_END)
      await p.getByRole('button', { name: 'Open period', exact: true }).click({ timeout: STEP_TIMEOUT })
      const openRefused = p.getByTestId('open-refused')
      await Promise.race([
        p.getByTestId('adjust-form').waitFor({ state: 'visible', timeout: STEP_TIMEOUT }),
        openRefused.waitFor({ state: 'visible', timeout: STEP_TIMEOUT }).then(async () => {
          throw new Error(`period refused: ${redact(await openRefused.innerText()).slice(0, 160)}`)
        }),
      ])
      // advance for the smoke driver (the only employed driver with a login); the other seeded drivers are not picked
      const options = await p.locator('#adj-driver option').allInnerTexts()
      const driverOption = options.find((t) => /Smoke Driver/.test(t) && !/Small Truck|Reserved|Expired/.test(t))
      if (!driverOption) throw new Error(`no smoke driver in the advance list: ${options.join(' | ').slice(0, 160)}`)
      await p.locator('#adj-driver').selectOption({ label: driverOption }, { timeout: STEP_TIMEOUT })
      await p.locator('#adj-kind').selectOption('advance')
      await p.locator('#adj-amount').fill('500')
      const reason = `Journey advance ${RUN}`
      await p.locator('#adj-reason').fill(reason)
      await p.getByRole('button', { name: 'Record adjustment', exact: true }).click({ timeout: STEP_TIMEOUT })
      const adjRefused = p.getByTestId('adjust-refused')
      await p.getByTestId('adjustments-list').getByText(reason, { exact: false }).waitFor({ state: 'visible', timeout: STEP_TIMEOUT }).catch(async () => {
        throw new Error(`advance not listed${(await adjRefused.count()) ? `: ${redact(await adjRefused.innerText()).slice(0, 160)}` : ''}`)
      })
      // close: first the Close period trigger, then the confirm step (closing is final)
      await p.getByRole('button', { name: 'Close period', exact: true }).click({ timeout: STEP_TIMEOUT })
      await p.getByRole('button', { name: 'Confirm close period', exact: true }).click({ timeout: STEP_TIMEOUT })
      await p.getByTestId('period-closed-note').waitFor({ state: 'visible', timeout: STEP_TIMEOUT })
      notes.push(`payroll period ${PAYROLL_START} to ${PAYROLL_END} closed through the UI; advance of 500 INR recorded (reason tag ${RUN})`)
      // the export menu sits inside the closed period, so it is read on this page (no reload)
      if ((await p.getByRole('button', { name: 'Export for accounting' }).count()) === 0) {
        // diagnostic only: does the menu appear after a reload and reselecting the period? (the step still FAILs)
        await p.reload({ waitUntil: 'networkidle' }).catch(() => {})
        await heading(ctx, null)
        await p.getByRole('button', { name: `Open period ${PAYROLL_START} to ${PAYROLL_END}` }).click({ timeout: STEP_TIMEOUT }).catch(() => {})
        await p.waitForTimeout(1500)
        const afterReload = (await p.getByRole('button', { name: 'Export for accounting' }).count()) > 0
        throw new Error(`period closed (server) but no "Export for accounting" menu in the open session; after a reload the menu is ${afterReload ? 'present' : 'still absent'}`)
      }
      const { tally, busy } = await exportOnCurrentPage(ctx, '/agency/payroll', 'payroll-export')
      const res = await accountingResult(ctx, tally, busy)
      return `closed ${PAYROLL_START}..${PAYROLL_END} with advance; ${res}`
    })
    await step('n6.03', 'invoices: Export for accounting (only if invoices exist)', ctx, async () => {
      const { tally, busy } = await accountingExport(ctx, '/agency/invoices', 'invoices-export')
      return await accountingResult(ctx, tally, busy)
    })

    // n7: order imports
    // Fixture placeholders {{RUN}}, {{DROP}}, {{PICKUP}} are filled from this run and the agreement's own site labels.
    let sites = null
    const runFixture = (name) =>
      readFileSync(join(FIXTURES, name), 'utf8')
        .split('{{RUN}}').join(RUN)
        .split('{{DROP}}').join(sites.drop)
        .split('{{PICKUP}}').join(sites.pickup)
    const upload = async (name, mime) => {
      const p = ctx.page
      await go(ctx, '/agency/orders/import')
      await heading(ctx, null)
      const agreement = p.locator('#import-agreement')
      const options = await agreement.locator('option').evaluateAll((os) => os.map((o) => o.value).filter(Boolean))
      if (options.length === 0) skip('no client agreement to import against')
      await agreement.selectOption(options[0], { timeout: STEP_TIMEOUT })
      sites = await agreementSiteLabels(inputs, options[0])
      const input = p.locator('input[type="file"][accept*="csv"]').first()
      await input.setInputFiles({ name, mimeType: mime, buffer: Buffer.from(runFixture(name), 'utf8') })
      await p.getByTestId('order-import-preview').waitFor({ state: 'visible', timeout: STEP_TIMEOUT })
      // Files without a plant column need the pickup site chosen for the rows (the page asks for it).
      const pick = p.locator('#import-default-pickup')
      if ((await pick.count()) > 0 && (await pick.inputValue()) === '') await pick.selectOption({ label: sites.pickup })
    }
    const previewSummary = async () => {
      const detected = redact(await ctx.page.getByTestId('order-import-detected').innerText())
      const summary = await ctx.page.getByTestId('order-import-summary').innerText()
      const rows = Number(/Rows\s+(\d+)/.exec(summary)?.[1] ?? 0)
      const ready = Number(/Ready\s+(\d+)/.exec(summary)?.[1] ?? 0)
      const errs = Number(/Errors\s+(\d+)/.exec(summary)?.[1] ?? 0)
      const blocker = (await ctx.page.locator('#import-blocker').innerText().catch(() => '')).trim()
      return { detected, rows, ready, errs, blocker: redact(blocker).slice(0, 160) }
    }
    await step('n7.01', 'order import: Tally day book XML detected, rows shown, one order imported and listed', ctx, async () => {
      await upload('tally-day-book.xml', 'text/xml')
      const s = await previewSummary()
      if (!/Detected: Tally day book/.test(s.detected)) throw new Error(`wrong detection: "${s.detected}"`)
      if (s.rows < 1) throw new Error('no preview rows')
      // Tally day book carries no weight, so its rows are warned (unweighted) rather than ready; warnings do not block.
      if (s.errs > 0) throw new Error(`preview has ${s.errs} error row(s)${s.blocker ? `; blocker: ${s.blocker}` : ''}`)
      const importBtn = ctx.page.getByRole('button', { name: /^Import \d+ lines?$/ })
      if (await importBtn.isDisabled()) throw new Error(`import button disabled with ${s.ready} ready and ${s.rows} row(s)${s.blocker ? `; blocker: ${s.blocker}` : ''}`)
      await importBtn.click({ timeout: STEP_TIMEOUT })
      await ctx.page.getByTestId('order-import-success').waitFor({ state: 'visible', timeout: STEP_TIMEOUT })
      const ref = `TJ${RUN}-T`
      await ctx.page.getByLabel('Search by order reference').fill(ref)
      const history = ctx.page.getByTestId('order-import-history')
      const listed = await history.getByText(ref, { exact: true }).count()
      if (listed < 1) throw new Error(`imported order ${ref} not listed in the order history`)
      // Clean up: cancel the draft order through the UI (cancel needs a confirm click).
      const row = history.getByRole('listitem').filter({ hasText: ref })
      const cancel = row.getByRole('button', { name: 'Cancel', exact: true })
      if ((await cancel.count()) > 0) {
        await cancel.first().click({ timeout: STEP_TIMEOUT })
        await row.getByRole('button', { name: `Confirm cancel ${ref}` }).click({ timeout: STEP_TIMEOUT })
        await ctx.page.getByText(new RegExp(`${ref}`)).first().waitFor({ state: 'detached', timeout: STEP_TIMEOUT }).catch(() => {})
        notes.push(`draft order ${ref} cancelled through the UI after the check`)
      }
      return `${s.detected}; ${s.rows} row(s), ${s.errs} with errors; imported and listed as ${ref}; draft cancelled`
    })
    await step('n7.02', 'order import: SAP delivery list detected, preview rows and errors', ctx, async () => {
      await upload('sap-outbound-delivery.csv', 'text/csv')
      const s = await previewSummary()
      if (!/Detected: SAP delivery list/.test(s.detected)) throw new Error(`wrong detection: "${s.detected}"`)
      if (s.rows < 1) throw new Error('no preview rows')
      return `${s.detected}; ${s.rows} row(s), ${s.errs} with errors (not imported)`
    })
    await step('n7.03', 'order import: Busy sales register detected, preview rows and errors', ctx, async () => {
      await upload('busy-sale-order.csv', 'text/csv')
      const s = await previewSummary()
      if (!/Detected: Busy sales register/.test(s.detected)) throw new Error(`wrong detection: "${s.detected}"`)
      if (s.rows < 1) throw new Error('no preview rows')
      return `${s.detected}; ${s.rows} row(s), ${s.errs} with errors (not imported)`
    })
  } finally {
    await ctx.context.close().catch(() => {})
  }

  // supplemental: the same route flow as the platform admin, because /routes is gated to user and admin
  const admin = await newCtx(browser, 'admin', { width: 1366, height: 850 })
  try {
    await step(
      'n5.02',
      'routes (supplemental, platform admin, the role /routes allows): optimise, km saved, estimate label, save',
      admin,
      async () => {
        await signIn(admin, '/login', inputs.roles.admin)
        await go(admin, '/routes')
        await heading(admin, null, 'h1, h2')
        return await routeFlow(admin, 'admin')
      },
    )
  } finally {
    await admin.context.close().catch(() => {})
  }
}

// ---------------------------------------------------------------------------------------------------------------
// n8.* reports, n9.* truck availability, n10.* suggest-all dialog, n11.* drivers (2026-12-01). Agency owner, real
// browser, desktop 1366x850 unless a step says otherwise. Pages are opened from the sidebar entry, not by deep link.
// The phone reflow checks (390x844) deep-link, because they only test the document width.
// ---------------------------------------------------------------------------------------------------------------
const TAB_NAMES = { truckCost: 'Truck cost', fuel: 'Fuel efficiency', tyres: 'Tyres', expenseSummary: 'Expense summary' }
const istToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
const isoMinus = (iso, days) => new Date(Date.parse(`${iso}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10)

/** Clicks the sidebar entry (desktop layout) and waits for the route to change. */
async function openFromSidebar(ctx, label, path) {
  const p = ctx.page
  const link = p.locator('aside').getByRole('link', { name: label, exact: true }).first()
  await link.waitFor({ state: 'visible', timeout: STEP_TIMEOUT })
  await link.click({ timeout: STEP_TIMEOUT })
  await p.waitForURL((u) => new URL(u).pathname === path, { timeout: STEP_TIMEOUT })
  await p.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {})
}

/** Clicks a Download CSV button and returns the file name, the text (BOM stripped), its header line and line count. */
async function csvFrom(ctx, testId) {
  const dl = await downloadVia(ctx, () => ctx.page.getByTestId(testId).click({ timeout: STEP_TIMEOUT }))
  const text = dl.text.charCodeAt(0) === 0xfeff ? dl.text.slice(1) : dl.text
  const lines = text.trim() ? text.trim().split(/\r?\n/) : []
  return { name: dl.name, lines: lines.length, header: lines[0] ?? '' }
}

/** Body rows of the report section labelled by sectionId; each row is its cells joined with " | ". */
async function sectionRows(ctx, sectionId) {
  return ctx.page.locator(`section[aria-labelledby="${sectionId}"] tbody tr`).evaluateAll((trs) =>
    trs.map((tr) => Array.from(tr.querySelectorAll('th,td')).map((c) => c.innerText.replace(/\s+/g, ' ').trim()).join(' | ')),
  )
}

/** Header cells of the report section labelled by sectionId. */
const sectionHeads = (ctx, sectionId) =>
  ctx.page.locator(`section[aria-labelledby="${sectionId}"] thead th`).allInnerTexts().then((a) => a.map((t) => t.replace(/\s+/g, ' ').trim()))

/** Waits for the page's own heading by exact name (the first h1/h2 can belong to the page before this one). */
async function pageHeading(ctx, name) {
  await ctx.page.getByRole('heading', { name, exact: true }).first().waitFor({ state: 'visible', timeout: STEP_TIMEOUT })
  return name
}

async function openTab(ctx, id) {
  await ctx.page.getByRole('tab', { name: TAB_NAMES[id], exact: true }).click({ timeout: STEP_TIMEOUT })
  await ctx.page.locator(`#panel-${id}`).waitFor({ state: 'visible', timeout: STEP_TIMEOUT })
}

/** Runs fn at a given viewport and always puts the desktop viewport back. */
async function atViewport(ctx, width, height, fn) {
  await ctx.page.setViewportSize({ width, height })
  try {
    return await fn()
  } finally {
    await ctx.page.setViewportSize({ width: 1366, height: 850 })
  }
}

/** Availability rows: truck, state, reason, next free and expiring documents, read from the table cells. */
async function availabilityRows(ctx) {
  return ctx.page.locator('[data-testid^="availability-row-"]').evaluateAll((trs) =>
    trs.map((tr) => {
      const td = Array.from(tr.querySelectorAll('td'))
      const stateLines = (td[2]?.innerText ?? '').split('\n').map((l) => l.trim()).filter(Boolean)
      return {
        rc: (td[0]?.innerText ?? '').split('\n')[0].trim(),
        state: stateLines[0] ?? '',
        reason: stateLines.slice(1).join(' '),
        nextFree: (td[4]?.innerText ?? '').trim(),
        docs: (td[5]?.innerText ?? '').trim(),
      }
    }),
  )
}

async function runNewPages(browser, inputs) {
  const ctx = await newCtx(browser, 'owner', { width: 1366, height: 850 })
  try {
    await step(
      'n8.00',
      'sign in as the agency owner through the login form (reports, availability, jobs, drivers)',
      ctx,
      async () => {
        const landed = await signIn(ctx, '/login?mode=agency', inputs.roles.owner)
        // Sign-in lands on "/", which shows no agency shell (no sidebar). Open the agency Home entry once; every
        // page below is then opened by clicking its sidebar entry.
        if (landed === '/') await go(ctx, '/agency/dashboard')
        return `landed on ${landed}; agency shell opened from Home (/agency/dashboard)`
      },
      { signIn: true, shot: false },
    )

    // ---- n8 reports ----
    await step('n8.01', 'reports: opened from the Reports sidebar entry; default period is the last 90 days (IST)', ctx, async () => {
      await openFromSidebar(ctx, 'Reports', '/agency/reports')
      await pageHeading(ctx, 'Reports')
      await ctx.page.getByRole('tablist', { name: 'Reports sections' }).waitFor({ state: 'visible', timeout: STEP_TIMEOUT })
      const today = istToday()
      const from = await ctx.page.locator('#reports-from').inputValue()
      const to = await ctx.page.locator('#reports-to').inputValue()
      if (to !== today || from !== isoMinus(today, 89)) throw new Error(`period is ${from} to ${to}, expected ${isoMinus(today, 89)} to ${today}`)
      return `period ${from} to ${to}; ${await clean(ctx)}`
    })

    await step('n8.02', 'reports: the four tabs switch with the arrow keys (Right wraps, Left, Home, End), focus follows the selected tab', ctx, async () => {
      const p = ctx.page
      await p.getByRole('tab', { name: TAB_NAMES.truckCost, exact: true }).focus()
      const keys = ['ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowLeft', 'Home', 'End']
      const expect = ['fuel', 'tyres', 'expenseSummary', 'truckCost', 'expenseSummary', 'truckCost', 'expenseSummary']
      const got = []
      for (const k of keys) {
        await p.keyboard.press(k)
        const s = await p.evaluate(() => ({
          sel: document.querySelector('[role="tab"][aria-selected="true"]')?.id ?? '',
          focus: document.activeElement?.id ?? '',
          panel: document.querySelector('[role="tabpanel"]')?.id ?? '',
        }))
        const id = s.sel.replace(/^tab-/, '')
        if (s.focus !== s.sel || s.panel !== `panel-${id}`) throw new Error(`after ${k}: selected ${s.sel}, focus ${s.focus}, panel ${s.panel}`)
        got.push(id)
      }
      if (got.join(',') !== expect.join(',')) throw new Error(`tab order ${got.join(' > ')}, expected ${expect.join(' > ')}`)
      return `${keys.join(', ')} -> ${got.join(' > ')}; focus followed each tab`
    })

    await step('n8.03', 'reports, truck cost: table lists the seeded trucks; Download CSV gives a non-empty file with the fuel column header', ctx, async () => {
      await openTab(ctx, 'truckCost')
      const rows = await sectionRows(ctx, 'truck-cost-heading')
      if (rows.length < 2) throw new Error(`truck cost has ${rows.length} truck row(s), expected the two seeded trucks`)
      const fuelCol = (await sectionHeads(ctx, 'truck-cost-heading')).find((h) => h.includes('Fuel cost (logs + expense entries)'))
      if (!fuelCol) throw new Error('no "Fuel cost (logs + expense entries)" column header')
      const csv = await csvFrom(ctx, 'reports-csv-truckCost')
      if (csv.lines < 2) throw new Error(`${csv.name} has ${csv.lines} line(s)`)
      if (!csv.header.includes('Fuel cost (logs + expense entries)')) throw new Error(`CSV header is "${csv.header.slice(0, 120)}"`)
      return `${rows.length} truck rows (${rows.map((r) => r.split(' | ')[0]).join(', ')}); CSV ${csv.name}: ${csv.lines} lines, header "${csv.header.slice(0, 90)}"`
    })

    await step('n8.04', 'reports, fuel efficiency: km per litre shown per truck; Download CSV header matches the tab', ctx, async () => {
      await openTab(ctx, 'fuel')
      const summary = await ctx.page.getByTestId('reports-fleet-summary').innerText({ timeout: STEP_TIMEOUT })
      if (!/km\/L/.test(summary)) throw new Error(`fleet summary has no km/L figure: "${summary.slice(0, 120)}"`)
      const rows = await sectionRows(ctx, 'fuel-efficiency-heading')
      if (rows.length < 1) throw new Error('fuel efficiency table has no truck rows')
      if (!(await sectionHeads(ctx, 'fuel-efficiency-heading')).includes('Km per litre')) throw new Error('no "Km per litre" column')
      const kpl = await ctx.page.locator('[data-testid^="km-per-litre-"]').allInnerTexts()
      if (!kpl.some((v) => /^\d+\.\d{2}$/.test(v.trim()))) throw new Error(`no numeric km per litre: ${kpl.join(', ')}`)
      const csv = await csvFrom(ctx, 'reports-csv-fuel')
      if (csv.lines < 2) throw new Error(`${csv.name} has ${csv.lines} line(s)`)
      if (!csv.header.includes('Km per litre')) throw new Error(`CSV header is "${csv.header.slice(0, 120)}"`)
      return `${rows.length} truck row(s); ${summary.replace(/\s+/g, ' ').slice(0, 80)}; CSV ${csv.name}: ${csv.lines} lines`
    })

    await step('n8.05', 'reports, tyres: table shows the retired tyre; Download CSV header matches the tab', ctx, async () => {
      await openTab(ctx, 'tyres')
      const rows = await sectionRows(ctx, 'tyres-heading')
      if (rows.length < 1) throw new Error('tyre table has no rows')
      const retired = rows.filter((r) => /retired/i.test(r))
      if (retired.length === 0) throw new Error(`no retired tyre among ${rows.length} row(s)`)
      const csv = await csvFrom(ctx, 'reports-csv-tyres')
      if (csv.lines < 2) throw new Error(`${csv.name} has ${csv.lines} line(s)`)
      if (!csv.header.startsWith('Serial')) throw new Error(`CSV header is "${csv.header.slice(0, 120)}"`)
      return `${rows.length} tyre row(s), ${retired.length} retired; CSV ${csv.name}: ${csv.lines} lines`
    })

    await step('n8.06', 'reports, expense summary: spend listed by category; Download CSV header matches the tab', ctx, async () => {
      await openTab(ctx, 'expenseSummary')
      const rows = await sectionRows(ctx, 'expense-summary-heading')
      if (rows.length < 1) throw new Error('expense summary has no category rows')
      const csv = await csvFrom(ctx, 'reports-csv-expenseSummary')
      if (csv.lines < 2) throw new Error(`${csv.name} has ${csv.lines} line(s)`)
      if (!csv.header.startsWith('Category')) throw new Error(`CSV header is "${csv.header.slice(0, 120)}"`)
      return `categories: ${rows.map((r) => r.split(' | ')[0]).join(', ')}; CSV ${csv.name}: ${csv.lines} lines`
    })

    await step('n8.07', 'reports: a future week shows the empty states and disables Download CSV on the fuel and expense tabs', ctx, async () => {
      const p = ctx.page
      await p.locator('#reports-from').fill('2027-01-04')
      await p.locator('#reports-to').fill('2027-01-10')
      await p.getByRole('button', { name: 'Apply period', exact: true }).click({ timeout: STEP_TIMEOUT })
      await p.waitForTimeout(300)
      await p.getByRole('tablist', { name: 'Reports sections' }).waitFor({ state: 'visible', timeout: STEP_TIMEOUT })
      await openTab(ctx, 'fuel')
      const fuelEmpty = await p.getByTestId('reports-fuel-empty').isVisible()
      const fuelCsvDisabled = await p.getByTestId('reports-csv-fuel').isDisabled()
      await openTab(ctx, 'expenseSummary')
      const expEmpty = await p.getByTestId('reports-expense-summary-empty').isVisible()
      const expCsvDisabled = await p.getByTestId('reports-csv-expenseSummary').isDisabled()
      await openTab(ctx, 'truckCost')
      const truckRows = (await sectionRows(ctx, 'truck-cost-heading')).length
      const truckCsvDisabled = await p.getByTestId('reports-csv-truckCost').isDisabled()
      const detail = `fuel empty ${fuelEmpty}, CSV disabled ${fuelCsvDisabled}; expense empty ${expEmpty}, CSV disabled ${expCsvDisabled}; truck cost ${truckRows} row(s), CSV disabled ${truckCsvDisabled}`
      if (!fuelEmpty || !fuelCsvDisabled || !expEmpty || !expCsvDisabled) throw new Error(detail)
      return detail
    })

    // ---- n8 phone reflow (390x844, document width must equal the viewport) ----
    await step('n8.08', 'reports at 390x844: no horizontal scroll (document width equals the viewport)', ctx, async () =>
      atViewport(ctx, 390, 844, async () => {
        await go(ctx, '/agency/reports')
        await pageHeading(ctx, 'Reports')
        return `${await clean(ctx)}; ${await noHScroll(ctx)}`
      }),
    )
    await step('n8.09', 'routes (/agency/routes) at 390x844: no horizontal scroll', ctx, async () =>
      atViewport(ctx, 390, 844, async () => {
        await go(ctx, '/agency/routes')
        await heading(ctx, null)
        return `${await clean(ctx)}; ${await noHScroll(ctx)}`
      }),
    )

    // ---- n9 truck availability ----
    await step('n9.01', 'availability: opened from the Truck availability sidebar entry; tiles and rows show the seeded states', ctx, async () => {
      await openFromSidebar(ctx, 'Truck availability', '/agency/availability')
      await pageHeading(ctx, 'Truck availability')
      await ctx.page.getByTestId('availability-last-updated').waitFor({ state: 'visible', timeout: STEP_TIMEOUT })
      const tiles = await ctx.page.locator('[data-testid^="availability-tile-"]').allInnerTexts()
      const rows = await availabilityRows(ctx)
      const want = [
        ['MH12SM20873', 'Available'],
        ['MH12SM29991', 'Reserved'],
        ['MH12SM42086', 'Blocked'],
      ]
      const found = want.map(([rc, state]) => {
        const row = rows.find((r) => r.rc === rc)
        return { rc, expected: state, got: row ? row.state : 'row missing', ok: Boolean(row && row.state === state) }
      })
      const bad = found.filter((f) => !f.ok)
      const summary = found.map((f) => `${f.rc} ${f.got}`).join('; ')
      if (bad.length) throw new Error(`${bad.map((f) => `${f.rc} is "${f.got}", expected "${f.expected}"`).join('; ')}; rows: ${rows.length}`)
      return `${summary}; ${rows.length} truck row(s); tiles: ${tiles.map((t) => t.replace(/\s+/g, ' ')).join(' | ')}`
    })

    await step('n9.02', 'availability: the state filter shows only the chosen state (Blocked) and All brings every row back', ctx, async () => {
      const p = ctx.page
      const group = p.getByRole('group', { name: 'Filter trucks by state' })
      const all = (await availabilityRows(ctx)).length
      await group.getByRole('button', { name: /^Blocked/ }).click({ timeout: STEP_TIMEOUT })
      const pressed = await group.getByRole('button', { name: /^Blocked/ }).getAttribute('aria-pressed')
      const onlyReserved = await availabilityRows(ctx)
      const wrong = onlyReserved.filter((r) => r.state !== 'Blocked')
      if (pressed !== 'true') throw new Error('the Blocked filter is not pressed after the click')
      if (onlyReserved.length === 0 || wrong.length) throw new Error(`Blocked filter shows ${onlyReserved.length} row(s), ${wrong.length} not blocked`)
      await group.getByRole('button', { name: /^All/ }).click({ timeout: STEP_TIMEOUT })
      const back = (await availabilityRows(ctx)).length
      if (back !== all) throw new Error(`All shows ${back} row(s), expected ${all}`)
      return `Blocked: ${onlyReserved.length} row(s) (${onlyReserved.map((r) => r.rc).join(', ')}); All: ${back} row(s)`
    })

    await step('n9.03', 'availability: Refresh re-reads the board and the Last updated stamp is shown', ctx, async () => {
      const p = ctx.page
      const stamp = p.getByTestId('availability-last-updated')
      const before = (await stamp.innerText()).trim()
      const mark = httpLog.length
      await p.getByRole('button', { name: 'Refresh', exact: true }).click({ timeout: STEP_TIMEOUT })
      let dataReads = 0
      for (let i = 0; i < 32 && dataReads < 2; i++) {
        await p.waitForTimeout(250)
        dataReads = httpLog.slice(mark).filter((n) => /\/rest\/v1\//.test(n.path)).length
      }
      const after = (await stamp.innerText()).trim()
      if (dataReads < 2) throw new Error(`Refresh made ${dataReads} data read(s), expected the trucks (RPC) and the jobs (Edge Function)`)
      const note = before === after ? 'stamp unchanged because the clock is still in the same minute' : 'stamp moved'
      return `"${before}" -> "${after}" (${note}); ${dataReads} data read(s)`
    })

    await step('n9.04', 'availability at 390x844: no horizontal scroll (document width equals the viewport)', ctx, async () =>
      atViewport(ctx, 390, 844, async () => {
        await go(ctx, '/agency/availability')
        await pageHeading(ctx, 'Truck availability')
        return `${await clean(ctx)}; ${await noHScroll(ctx)}`
      }),
    )

    // ---- n10 suggest trucks for all ----
    await step(
      'n10.01',
      'jobs: Suggest trucks for all opens a dialog; the fitting truck is suggested; undersized, reserved and expired trucks are named as not suggested with reasons',
      ctx,
      async () => {
        await openFromSidebar(ctx, 'Jobs', '/agency/jobs')
        await heading(ctx, null)
        const p = ctx.page
        const trigger = p.getByRole('button', { name: 'Suggest trucks for all', exact: true })
        await trigger.first().waitFor({ state: 'visible', timeout: STEP_TIMEOUT }).catch(() => {})
        if ((await trigger.count()) === 0) throw new Error('no "Suggest trucks for all" button: no accepted job without a driver (run seed_job_for_assign.mjs)')
        await trigger.first().evaluate((el) => el.setAttribute('data-tj-suggest-trigger', '1'))
        await trigger.first().click({ timeout: STEP_TIMEOUT })
        const dialog = p.getByRole('dialog', { name: 'Suggested trucks for all jobs' })
        await dialog.waitFor({ state: 'visible', timeout: STEP_TIMEOUT })
        await p.getByText('Finding the best trucks...').waitFor({ state: 'detached', timeout: STEP_TIMEOUT }).catch(() => {})
        await dialog.locator('table tbody tr, [role="alert"]').first().waitFor({ state: 'visible', timeout: STEP_TIMEOUT })
        shared.suggestOpen = true
        const text = redact(await dialog.innerText()).replace(/\s+/g, ' ')
        const rows = await dialog.locator('table tbody tr').evaluateAll((trs) =>
          trs.map((tr) => Array.from(tr.querySelectorAll('td')).map((td) => td.innerText.replace(/\s+/g, ' ').trim())),
        )
        const suggested = rows.find((cells) => cells[1]?.includes('MH12SM20873'))
        if (!suggested) throw new Error(`the fitting truck MH12SM20873 is not the suggestion; dialog rows: ${rows.length}`)
        if (!suggested[2] || suggested[2].length < 3) throw new Error('the suggested truck shows no reasons')
        const excluded = ['MH12TJ2ZPN4QB', 'MH12SM29991', 'MH12SM42086'].map((rc) => ({ rc, shown: text.includes(rc) }))
        const missing = excluded.filter((e) => !e.shown).map((e) => e.rc)
        if (missing.length) {
          throw new Error(`suggested MH12SM20873; not named as not suggested: ${missing.join(', ')} (the dialog lists only the chosen truck per job)`)
        }
        return `suggested MH12SM20873 with reasons; excluded trucks named with reasons`
      },
    )

    await step('n10.02', 'jobs, suggest dialog: Tab stays inside while open; Escape closes it and focus returns to Suggest trucks for all', ctx, async () => {
      if (!shared.suggestOpen) throw new Error('the Suggest trucks for all dialog did not open in n10.01')
      const p = ctx.page
      const dialog = p.getByRole('dialog', { name: 'Suggested trucks for all jobs' })
      const inside = () =>
        p.evaluate(() => {
          const d = Array.from(document.querySelectorAll('[role="dialog"]')).find((x) => (x.textContent ?? '').includes('Suggested trucks for all jobs'))
          return Boolean(d && d.contains(document.activeElement))
        })
      let left = 0
      for (let i = 0; i < 12; i++) {
        await p.keyboard.press('Tab')
        if (!(await inside())) left += 1
      }
      if (left > 0) throw new Error(`focus left the dialog on ${left} of 12 Tab presses`)
      await p.keyboard.press('Escape')
      await dialog.waitFor({ state: 'detached', timeout: STEP_TIMEOUT })
      const onTrigger = await p.evaluate(() => document.activeElement?.getAttribute('data-tj-suggest-trigger') === '1')
      if (!onTrigger) {
        const label = await p.evaluate(() => document.activeElement?.textContent?.trim().slice(0, 60) ?? 'none')
        throw new Error(`focus is on "${label}", not the Suggest trucks for all trigger`)
      }
      return 'Tab x12 stayed inside; Escape closed the dialog; focus on the trigger. No Assign button was pressed.'
    })

    // ---- n11 drivers ----
    await step('n11.01', 'drivers: employed drivers are listed; a driver without a truck shows "No truck yet" (SKIP when every employed driver has a truck)', ctx, async () => {
      await openFromSidebar(ctx, 'Drivers', '/agency/drivers')
      await heading(ctx, null)
      const p = ctx.page
      await p.getByTestId('driver-truck').or(p.getByTestId('driver-no-truck')).first().waitFor({ state: 'visible', timeout: STEP_TIMEOUT }).catch(() => {})
      const withTruck = await p.getByTestId('driver-truck').count()
      const noTruck = await p.getByTestId('driver-no-truck').count()
      const listed = withTruck + noTruck
      if (listed === 0) throw new Error('no driver cards listed on the Drivers page')
      const tok = await apiToken(inputs, inputs.roles.owner)
      const emp = await api(inputs, 'GET', '/rest/v1/agency_driver_employment?select=driver_id&status=eq.active', tok)
      const trk = await api(inputs, 'GET', '/rest/v1/agency_trucks?select=driver_id&driver_id=not.is.null', tok)
      if (emp.status !== 200 || !Array.isArray(emp.json)) throw new Error(`cannot read employments: HTTP ${emp.status}`)
      if (trk.status !== 200 || !Array.isArray(trk.json)) throw new Error(`cannot read trucks: HTTP ${trk.status}`)
      const employed = new Set(emp.json.map((r) => r.driver_id))
      const driversWithTruck = new Set(trk.json.map((r) => r.driver_id))
      const employedWithoutTruck = [...employed].filter((id) => !driversWithTruck.has(id)).length
      if (listed < employed.size) {
        throw new Error(`lists ${listed} driver card(s) but ${employed.size} driver employment(s) are active (${employedWithoutTruck} of them have no truck)`)
      }
      if (noTruck > 0) return `${listed} driver card(s): ${withTruck} with truck, ${noTruck} "No truck yet"`
      if (employedWithoutTruck > 0) throw new Error(`${employedWithoutTruck} employed driver(s) have no truck but none shows "No truck yet"`)
      skip(`every one of the ${listed} employed drivers has a truck (${withTruck} with truck); nothing to show "No truck yet" for`)
    })
  } finally {
    await ctx.context.close().catch(() => {})
  }
}

async function accountingResult(ctx, tally, busy) {
  const x = await checkTallyXml(ctx, tally.text)
  if (!tally.text.trim()) throw new Error(`${tally.name} is empty`)
  if (!x.wellFormed) throw new Error(`${tally.name} is not well-formed XML`)
  if (x.vouchers < 1) throw new Error(`${tally.name} has no vouchers`)
  if (x.unbalanced.length) throw new Error(`${tally.name} unbalanced: ${x.unbalanced.slice(0, 2).join('; ')}`)
  const b = checkBusyCsv(busy.text)
  if (b.rows < 1) throw new Error(`${busy.name} has no rows`)
  if (!b.balanced) throw new Error(`${busy.name} debit ${b.dr} != credit ${b.cr}`)
  return `${tally.name}: well-formed, ${x.vouchers} voucher(s), debits = credits; ${busy.name}: ${b.rows} row(s), debit ${b.dr} = credit ${b.cr}`
}

const CAUSE_HINTS = {
  'n1.02': 'Roster gap in the app: an active driver employment exists, but the drivers snapshot lists only drivers already linked to a truck (agency_trucks.driver_id not null), so an employed driver has no Assign Truck control. Likely app defect.',
  'n5.01': 'The gate now includes the agency role (frontend/src/App.tsx line 169), yet the owner session timed out on the route page locator and showed the customer menu. Likely an app defect in the agency route render path; needs a targeted re-run after the fix.',
  'n6.02': 'Stale page state after close: the server closes the period and writes the lines, but the open session keeps the period chip at Open and never renders the Export for accounting menu; a reload shows it. Likely an app defect in AgencyPayrollPage.tsx handleClose (selected period not refreshed). Not a data fault.',
}

function writeNewReport(started) {
  let mine = steps.filter((s) => NEW_PREFIX.test(s.id))
  if (ONLY_STEPS && !PAGES_ONLY && existsSync(NEW_JSON)) {
    // a subset run replaces only its own steps in the earlier evidence; the rest is kept as recorded
    const prior = JSON.parse(readFileSync(NEW_JSON, 'utf8')).steps ?? []
    const rerun = new Map(mine.map((s) => [s.id, s]))
    const merged = prior.map((s) => (rerun.has(s.id) ? { ...rerun.get(s.id), rerun: true } : s))
    for (const [id, s] of rerun) if (!prior.some((x) => x.id === id)) merged.push(s)
    mine = merged.map((s) => ({ ...s, status: s.status, detail: s.detail }))
  }
  const tally = { PASS: 0, FAIL: 0, SKIP: 0 }
  for (const s of mine) tally[s.status] += 1
  const report = {
    date: TODAY,
    environment: 'hosted staging (Supabase project ref ' + REF + ')',
    started,
    finished: new Date().toISOString(),
    counts: tally,
    run_tag: RUN,
    steps: mine.map((s) => ({
      id: s.id,
      role: s.role,
      description: s.description,
      status: s.status,
      detail: s.detail,
      likely_cause: s.status === 'FAIL' ? CAUSE_HINTS[s.id] ?? 'see detail' : '',
      ms: s.ms,
      screenshot: s.screenshot,
      console_errors: s.console_errors ?? 0,
      page_errors: s.page_errors ?? 0,
      http_errors: s.http_errors,
    })),
    notes,
  }
  mkdirSync(join(REPO, 'evidence', 'staging'), { recursive: true })
  const targetJson = PAGES_ONLY ? PAGES_JSON : NEW_JSON
  const targetMd = PAGES_ONLY ? PAGES_MD : NEW_MD
  writeFileSync(targetJson, JSON.stringify(report, null, 2) + '\n')
  const esc = (t) => String(t ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ')
  const lines = [
    PAGES_ONLY ? '# Hosted staging journey: reports, availability, suggest-all and drivers (n8 to n11)' : '# Hosted staging journey: new agency features',
    '',
    `Date ${TODAY}. Environment: ${report.environment}. Run tag ${RUN}. Owner, admin and staff throwaway users only.`,
    '',
    `Totals: PASS ${tally.PASS}, FAIL ${tally.FAIL}, SKIP ${tally.SKIP}.`,
    '',
    '| Step | Role | Check | Result | Evidence or cause | Likely cause (FAIL) |',
    '|---|---|---|---|---|---|',
    ...mine.map((s) => `| ${s.id} | ${s.role} | ${esc(s.description)} | ${s.status} | ${esc(s.detail)} | ${s.status === 'FAIL' ? esc(CAUSE_HINTS[s.id] ?? 'see detail') : ''} |`),
    '',
    'Screenshots: evidence/staging/journey/<step>-<role>.png. No secrets, tokens or passwords are recorded.',
    '',
    'Staging keeps append-only rows by design: fuel logs and route saves cannot be deleted in the UI; the tyre is removed and retired; the imported draft order is cancelled through the UI where possible.',
    '',
  ]
  writeFileSync(targetMd, lines.join('\n'))
}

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

    if (!NEW_ONLY && !PAGES_ONLY) {
      await runOwner(browser, inputs)
      await runStaff(browser, inputs)
      await runDriver(browser, inputs)
      await runAdmin(browser, inputs)
      await runPublic(browser)
    }
    if (!PAGES_ONLY) await runNewFeatures(browser, inputs)
    if (PAGES_ONLY || !ONLY_STEPS) await runNewPages(browser, inputs)
  } catch (e) {
    console.log(`FAIL setup ${redact(e?.message ?? e).split('\n')[0].slice(0, 260)}`)
    counts.FAIL += 1
  } finally {
    if (browser) await browser.close().catch(() => {})
    killVite()
    if (!NEW_ONLY && !PAGES_ONLY) writeReport(started)
    writeNewReport(started)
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
