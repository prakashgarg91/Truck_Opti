#!/usr/bin/env node
/**
 * Real-browser check of the NEW agency, driver and admin screens against the HOSTED STAGING Supabase project
 * (ref ydkhgclfjdksicpwqzmw). Read-only: sign-ins, page loads, tab switches, a quote lookup (read-only RPC) and
 * opening/closing one dialog. No download is clicked, no form is saved, no money moves.
 *
 *   node scripts/staging/new_screens_journey.browser.mjs
 *
 * What it does:
 *   - refuses to run unless the staging URL is https://ydkhgclfjdksicpwqzmw.supabase.co
 *   - starts vite on port 5311 (cwd frontend/) with the staging VITE_* values; kills the vite tree at the end
 *   - for 390x844 and 1280x900: signs in as OWNER (agency), STAFF, DRIVER and ADMIN through the real login form
 *   - visits each new screen; a route PASSes when it shows no error banner, no "Something went wrong", no denial
 *     text (except the expected denied state for STAFF on finance-only pages), no uncaught page error, no console
 *     error, no Supabase HTTP 5xx and no unexpected 4xx, and its key landmarks exist
 *   - checks, with the owner token, that PostgREST refuses GET /rest/v1/drivers?select=pan_number (token never printed)
 *   - screenshots: evidence/launch/screens/new/<role>-<viewport>-<route>.png (full page)
 *   - writes evidence/launch/new-screens-journey.md; exit code 1 on any FAIL (DATA-GAP is not a failure)
 *
 * Inputs (git-ignored, read from the checkout root; values are never printed or written):
 *   .env.staging        STAGING_SUPABASE_URL, STAGING_SUPABASE_ANON_KEY
 *   .env.staging.users  SMOKE_OWNER_*, SMOKE_STAFF_*, SMOKE_DRIVER_*, SMOKE_ADMIN_* (email and password)
 *
 * Not covered on purpose: the CUSTOMER role (no new screens in scope), the driver consent dialog, and any
 * download (the Tally/Busy buttons are checked for enabled/disabled state only).
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(here, '..', '..')
const REF = 'ydkhgclfjdksicpwqzmw'
const SUPA_HOST = `${REF}.supabase.co`
const PRIMARY_ENV = join(REPO, '.env.staging')
const PRIMARY_USERS = join(REPO, '.env.staging.users')
const PORT = 5311
const APP = `http://localhost:${PORT}`
const OUT_MD = join(REPO, 'evidence', 'launch', 'new-screens-journey.md')
const SHOT_DIR = join(REPO, 'evidence', 'launch', 'screens', 'new')
const NAV_TIMEOUT = 60000
const STEP_TIMEOUT = 15000
const VIEWPORTS = [
  { name: 'mobile', width: 390, height: 844 },
  { name: 'desktop', width: 1280, height: 900 },
]
// Error banners and crash text. "could not load" covers "Payables could not load" style headings.
const ERROR_TEXT = /Something went wrong|Unexpected error|Application error|could not load|failed to load|Could not load this trip/i
const DENIED_TEXT = /permission denied|not authori[sz]ed|do not have access|does not have access|access denied|forbidden/i
// Finance-only pages: a STAFF user must see a denied state or be redirected away, never a crash.
const FINANCE = new Set(['/agency/invoices', '/agency/tally-export', '/agency/payables', '/agency/profitability', '/agency/collections', '/agency/reports'])
// The owner's new screens (the staff user is checked on the same paths).
const AGENCY_ROUTES = [
  '/agency/quote',
  '/agency/tally-export',
  '/agency/payables',
  '/agency/profitability',
  '/agency/collections',
  '/agency/invoices',
  '/agency/reports',
  '/agency/drivers',
  '/agency/consignments',
]

let SECRETS = []
let viteChild = null
const results = []
const gaps = []
const setupErrors = []

class DataGap extends Error {}
const gap = (why) => {
  throw new DataGap(why)
}

// ---------------------------------------------------------------------------------------------------------------
// inputs, guards, redaction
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
  if (!url.includes(REF) || host !== SUPA_HOST) throw new Error(`refusing to run: staging URL is not project ${REF}`)
  if (!anon) throw new Error('STAGING_SUPABASE_ANON_KEY is missing in the staging env file')
  const users = parseEnvFile(PRIMARY_USERS)
  const who = (role) => ({ email: users[`SMOKE_${role}_EMAIL`] ?? '', password: users[`SMOKE_${role}_PASSWORD`] ?? '' })
  const roles = { owner: who('OWNER'), staff: who('STAFF'), driver: who('DRIVER'), admin: who('ADMIN') }
  for (const [name, r] of Object.entries(roles)) {
    if (!r.email || !r.password) throw new Error(`SMOKE_${name.toUpperCase()}_EMAIL or _PASSWORD is missing`)
  }
  return { url, anon, roles }
}

/** Removes every secret value (anon key, passwords, login emails) from a string. */
function redact(s) {
  let t = String(s ?? '')
  for (const v of SECRETS) if (v && v.length >= 6) t = t.split(v).join('[redacted]')
  return t
}

/** Collapses whitespace, redacts, truncates. Every text field that reaches the evidence goes through this. */
function clean(s, max = 200) {
  return redact(String(s ?? '')).replace(/\s+/g, ' ').trim().slice(0, max)
}

// ---------------------------------------------------------------------------------------------------------------
// vite
// ---------------------------------------------------------------------------------------------------------------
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
/** A role session. rc.cur holds what was captured during the current route visit. */
async function newRoleCtx(browser, vp) {
  const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, locale: 'en-IN' })
  const page = await context.newPage()
  const rc = { context, page, cur: fresh() }
  context.on('response', (r) => {
    try {
      const u = new URL(r.url())
      if (u.hostname === SUPA_HOST && r.status() >= 400) rc.cur.net.push({ status: r.status(), method: r.request().method(), path: u.pathname })
    } catch {
      /* ignore */
    }
  })
  page.on('pageerror', (e) => rc.cur.pageErr.push(clean(e.message, 200)))
  page.on('console', (m) => {
    if (m.type() !== 'error') return
    const t = clean(m.text(), 200)
    // Browser resource lines are judged by the Supabase response list above; Vite HMR chatter is dev tooling.
    if (/Failed to load resource|\[vite\]|WebSocket connection to/.test(t)) rc.cur.notes.push(t)
    else rc.cur.consoleErr.push(t)
  })
  return rc
}

function fresh() {
  return { net: [], pageErr: [], consoleErr: [], notes: [] }
}

const bodyText = (page) => page.evaluate(() => document.body.innerText).catch(() => '')

async function signIn(rc, loginPath, who) {
  const p = rc.page
  await p.goto(`${APP}${loginPath}`, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT })
  await p.getByPlaceholder('your@email.com or login ID').fill(who.email, { timeout: NAV_TIMEOUT })
  await p.getByPlaceholder('Enter your password').fill(who.password, { timeout: NAV_TIMEOUT })
  await p.getByRole('button', { name: /sign in with password/i }).click({ timeout: NAV_TIMEOUT })
  try {
    await p.waitForURL((u) => !/^\/(login|otp|auth)(\/|$)/.test(u.pathname), { timeout: NAV_TIMEOUT })
  } catch {
    throw new Error(`still on ${new URL(p.url()).pathname} after sign-in`)
  }
  await p.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {})
}

async function expectH1(page, re) {
  const loc = page.locator('h1:visible').first()
  await loc.waitFor({ state: 'visible', timeout: STEP_TIMEOUT }).catch(() => {})
  const t = clean(await loc.innerText().catch(() => ''), 120)
  if (!t) throw new Error('no visible h1')
  if (!re.test(t)) throw new Error(`h1 "${t}" does not match ${re}`)
  return t
}

async function expectVisible(page, selector, what) {
  const loc = page.locator(selector).first()
  try {
    await loc.waitFor({ state: 'visible', timeout: STEP_TIMEOUT })
  } catch {
    throw new Error(`${what} not visible`)
  }
  return loc
}

async function noErrorText(page) {
  const body = await bodyText(page)
  const m = ERROR_TEXT.exec(body)
  if (m) throw new Error(`error text on page: "${clean(body.slice(Math.max(0, m.index - 30), m.index + 80), 120)}"`)
}

// ---------------------------------------------------------------------------------------------------------------
// route checks. Each returns a detail string, throws (FAIL), or calls gap() (DATA-GAP).
// ---------------------------------------------------------------------------------------------------------------
const CHECKS = {
  '/agency/quote': async ({ page }) => {
    await expectH1(page, /Rate quote/)
    const pin = page.locator('#quote-pickup-pin')
    if (!(await pin.isVisible().catch(() => false))) gap('quote form not shown: no client rate card or no vehicle types on staging')
    await pin.fill('411001')
    await page.locator('#quote-drop-pin').fill('400001')
    const vehicleOpts = await page.locator('#quote-vehicle option').evaluateAll((os) => os.map((o) => o.value).filter(Boolean))
    if (!vehicleOpts.length) gap('no vehicle types in the quote form')
    await page.locator('#quote-vehicle').selectOption(vehicleOpts[0])
    const clientOpts = await page.locator('#quote-client option').evaluateAll((os) => os.map((o) => o.value).filter(Boolean))
    if (!clientOpts.length) gap('no client rate card to quote against')
    await page.locator('#quote-client').selectOption(clientOpts[0])
    await page.locator('form[aria-label="Quote inputs"] button[type="submit"]').click({ timeout: STEP_TIMEOUT })
    await expectVisible(page, '[data-testid="quote-serviceability"]', 'serviceability block after the 411001 to 400001 lookup')
    const statusLine = clean(await page.locator('[data-testid="quote-serviceability"] [role="status"]').innerText(), 400)
    if (!statusLine) throw new Error('serviceability block is empty')
    if (!/^Serviceable by an active lane/.test(statusLine)) throw new Error(`expected "serviceable" for 411001 to 400001, got "${statusLine}"`)
    return `lookup 411001 to 400001 ran; serviceability: "${statusLine}"`
  },

  '/agency/tally-export': async ({ page }) => {
    await expectH1(page, /Tally and Busy export/)
    await expectVisible(page, '[data-testid="tally-mapping-form"]', 'mapping form')
    if (await page.getByTestId('tally-empty').isVisible().catch(() => false)) gap('no invoices to export: download buttons not testable')
    const xml = page.getByTestId('tally-download-xml')
    const csv = page.getByTestId('tally-download-csv')
    await xml.waitFor({ state: 'attached', timeout: STEP_TIMEOUT })
    const xd = await xml.isDisabled()
    const cd = await csv.isDisabled()
    const reason = await page.getByTestId('tally-block-reason').isVisible().catch(() => false)
    // The company-name hint ("Enter the Tally company name above...") explains a disabled XML button.
    const hint = await page.getByText(/Enter the Tally company name/).isVisible().catch(() => false)
    if ((xd || cd) && !reason && !hint) throw new Error('a download button is disabled with no block reason shown')
    return `XML ${xd ? 'disabled' : 'enabled'}, CSV ${cd ? 'disabled' : 'enabled'}${reason ? ', block reason shown' : hint ? ', company-name hint shown' : ''} (not clicked)`
  },

  '/agency/payables': async ({ page }) => {
    await expectH1(page, /Payables and driver advances/)
    const tabs = page.getByRole('tab')
    const n = await tabs.count()
    if (n < 2) throw new Error(`${n} tab(s) found, expected several`)
    const names = []
    for (let i = 0; i < n; i++) {
      const t = tabs.nth(i)
      names.push(clean(await t.innerText(), 30))
      await t.click({ timeout: STEP_TIMEOUT })
      await page.waitForTimeout(300)
      await noErrorText(page)
    }
    return `${n} tabs (${names.join(' | ')}); each opens without an error`
  },

  '/agency/profitability': async ({ page }) => {
    await expectH1(page, /Truck profitability/)
    await expectVisible(page, '#profitability-period-heading', 'period picker')
    const table = await page.getByTestId('profitability-table').isVisible().catch(() => false)
    const empty = await page.getByTestId('profitability-empty').isVisible().catch(() => false)
    if (!table && !empty) throw new Error('neither the profitability table nor its empty state is shown')
    return table ? 'period picker and table shown' : 'period picker and empty state shown'
  },

  '/agency/collections': async ({ page }) => {
    await expectH1(page, /Collections/)
    await expectVisible(page, '#collections-range', 'date range section')
    await expectVisible(page, '#collections-summary', 'totals section')
    const lists = await page.locator('[aria-label="Collections not yet deposited"]').count()
    return `range and totals visible; deposit list present: ${lists > 0 ? 'yes' : 'no rows to show'}`
  },

  '/agency/invoices': async ({ page }) => {
    await expectH1(page, /Freight invoices/)
    const btn = page.getByRole('button', { name: /GST treatment/i }).first()
    if ((await btn.count()) > 0) {
      await btn.click({ timeout: STEP_TIMEOUT })
      await page.getByRole('dialog').first().waitFor({ state: 'visible', timeout: STEP_TIMEOUT })
      await page.keyboard.press('Escape')
      return 'GST treatment dialog opened and closed'
    }
    // A confirmed agency shows no banner on the list; the GST panel sits inside the New invoice form, which
    // opens and closes without saving anything.
    if ((await page.getByTestId('gst-unconfirmed-banner').count()) > 0) return 'GST treatment not confirmed banner shown'
    await page.getByRole('button', { name: 'New invoice' }).click({ timeout: STEP_TIMEOUT })
    await expectVisible(page, '#inv-gst-title', 'GST treatment panel in the new invoice form')
    await page.getByRole('button', { name: 'Close form' }).click({ timeout: STEP_TIMEOUT })
    return 'GST treatment panel opened and closed (GST confirmed; no banner)'
  },

  '/agency/reports': async ({ page }) => {
    await expectH1(page, /Reports/)
    const tab = page.getByRole('tab', { name: /Outstanding/i }).first()
    if ((await tab.count()) > 0) await tab.click({ timeout: STEP_TIMEOUT })
    await expectVisible(page, '#outstanding-heading', 'Outstanding and ageing section')
    return 'Outstanding and ageing section shown'
  },

  '/agency/drivers': async ({ page }) => {
    await expectH1(page, /Drivers/)
    const cards = page.getByTestId('employment-card')
    const n = await cards.count()
    if (n === 0) gap('no employment records on staging: licence masking not testable')
    const txt = clean(await cards.first().innerText(), 400)
    if (!/X{4}/.test(txt)) throw new Error('licence is not shown masked as XXXX...')
    if (/[A-Z]{2}[- ]?\d{2}[- ]?\d{4}/.test(txt)) throw new Error('an unmasked licence number is visible in the card')
    const reveal = cards.first().getByRole('button', { name: /reveal/i })
    if ((await reveal.count()) === 0) throw new Error('no Reveal control for the owner on the licence')
    return `${n} employment card(s): licence masked, Reveal control present (not clicked)`
  },

  '/agency/consignments': async ({ page }) => {
    await expectH1(page, /Consignments/)
    if (await page.getByTestId('consignments-empty').isVisible().catch(() => false)) {
      gap('no consignments on staging: consignee, freight terms and proof panels not testable')
    }
    const body = await bodyText(page)
    if (!/Consignee/i.test(body)) throw new Error('consignee panel text missing')
    const toggle = page.locator('button[aria-expanded]').filter({ hasText: /proof/i }).first()
    if ((await toggle.count()) > 0) {
      if ((await toggle.getAttribute('aria-expanded')) !== 'false') throw new Error('proof photos panel is not collapsed')
    } else if (!/Proof/.test(body)) {
      throw new Error('proof photos panel missing')
    }
    return `consignee panel shown; proof photos panel ${(await toggle.count()) ? 'collapsed' : 'present'}`
  },

  '/driver/dashboard': async ({ page }) => {
    const h = await page.evaluate(() => document.querySelector('h1')?.textContent ?? '')
    if (!/Driver dashboard/i.test(h)) throw new Error(`dashboard heading missing (h1 "${clean(h, 60)}")`)
    return 'dashboard heading present'
  },

  '/admin/support-access': async ({ page }) => {
    await expectH1(page, /Support access/)
    await expectVisible(page, '#support-start-heading', 'start support access form heading')
    const forms = await page.locator('form').count()
    if (forms === 0) throw new Error('no form rendered')
    return `form renders (${forms} form element(s))`
  },

  '/admin/drivers': async ({ page }) => {
    await expectH1(page, /Driver/i)
    return 'driver approvals page heading shown'
  },

  '/admin/agencies': async ({ page }) => {
    await expectH1(page, /Agency Approvals/i)
    return 'agency approvals heading shown'
  },
}

/** Trip page: "Active Trip" or a completed-delivery state. A "Could not load" error is caught by noErrorText. */
const TRIP_CHECK = async ({ page }) => {
  const ok = await page.locator('h1:visible, h2:visible').filter({ hasText: /Active Trip|Delivery Complete/ }).count()
  if (ok === 0) throw new Error('trip page shows neither "Active Trip" nor a completed state')
  // Read-only: the Delivery proof panel must render (its consignment card is shown, nothing is submitted).
  const proof = page.locator('#delivery-proof-heading')
  await proof.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {})
  if ((await proof.count()) === 0) throw new Error('trip page has no "Delivery proof" panel (no consignment on the trip)')
  return 'trip page heading and Delivery proof panel shown (no delivery submitted)'
}

// ---------------------------------------------------------------------------------------------------------------
// route runner
// ---------------------------------------------------------------------------------------------------------------
const slugOf = (path) => path.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '')

async function runRoute(rc, role, vp, route) {
  const row = { role: role.name, viewport: vp.name, route: route.label ?? route.path, result: 'PASS', notes: [], shot: null, net4xx: 0, net5xx: 0 }
  if (route.skip) {
    row.result = 'DATA-GAP'
    row.notes.push(route.skip)
    gaps.push(`${role.name} ${vp.name} ${row.route}: ${route.skip}`)
    results.push(row)
    return
  }
  rc.cur = fresh()
  const fail = (m) => {
    row.result = 'FAIL'
    row.notes.push(m)
  }
  try {
    await rc.page.goto(`${APP}${route.path}`, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT })
    await rc.page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {})
    await rc.page.waitForTimeout(700)
  } catch (e) {
    fail(`navigation: ${clean(e?.message, 120)}`)
    results.push(row)
    return
  }
  const finalPath = new URL(rc.page.url()).pathname
  row.path = finalPath
  const body = await bodyText(rc.page)
  const denied = DENIED_TEXT.test(body)

  // Staff on finance pages: a denied state or a redirect is expected. Other pages must simply load.
  const staffFinance = role.key === 'staff' && FINANCE.has(route.path)
  if (staffFinance) {
    if (finalPath !== route.path) row.notes.push(`redirected to ${finalPath} (denied as expected)`)
    else if (denied) row.notes.push('denied state shown (as expected)')
    else row.notes.push('content visible: this staff user has the finance scope')
  } else if (denied && role.key === 'staff') {
    // Staff scope is not known in advance: a section that shows its own denied state is expected, not a crash.
    row.notes.push('denied state shown in part of the page (staff scope)')
  } else if (denied) {
    fail('denial text on the page')
  }
  if (ERROR_TEXT.test(body)) fail(`error text: "${clean(ERROR_TEXT.exec(body)[0], 60)}"`)

  // Route-specific landmarks
  const check = route.check ?? null
  if (check) {
    try {
      const detail = await check(rc)
      if (detail) row.notes.push(detail)
    } catch (e) {
      if (e instanceof DataGap) {
        if (row.result === 'PASS') row.result = 'DATA-GAP'
        row.notes.push(`DATA-GAP: ${e.message}`)
        gaps.push(`${role.name} ${vp.name} ${row.route}: ${e.message}`)
      } else {
        fail(clean(e?.message, 200))
      }
    }
  }

  // Console, page errors and HTTP answers from the Supabase host
  for (const m of rc.cur.pageErr) fail(`uncaught page error: ${m}`)
  for (const m of rc.cur.consoleErr) fail(`console error: ${m}`)
  row.net5xx = rc.cur.net.filter((n) => n.status >= 500).length
  row.net4xx = rc.cur.net.filter((n) => n.status < 500).length
  for (const n of rc.cur.net.filter((n) => n.status >= 500)) fail(`HTTP ${n.status} ${n.method} ${n.path}`)
  const unexpected4xx = rc.cur.net.filter((n) => n.status < 500 && !(staffFinance && (n.status === 401 || n.status === 403)))
  if (unexpected4xx.length) {
    const first = unexpected4xx[0]
    const msg = `HTTP ${first.status} ${first.method} ${first.path}${unexpected4xx.length > 1 ? ` (+${unexpected4xx.length - 1} more)` : ''}`
    if (role.key === 'staff') row.notes.push(`note: ${msg}`)
    else fail(msg)
  }
  if (rc.cur.notes.length) row.notes.push(`browser notes: ${rc.cur.notes.length}`)

  // Screenshot (full page) for every visited route
  if (!rc.page.isClosed()) {
    mkdirSync(SHOT_DIR, { recursive: true })
    const file = `${role.key}-${vp.name}-${slugOf(route.path)}.png`
    try {
      await rc.page.screenshot({ path: join(SHOT_DIR, file), fullPage: true, timeout: STEP_TIMEOUT })
      row.shot = `evidence/launch/screens/new/${file}`
    } catch {
      row.notes.push('screenshot failed')
    }
  }
  results.push(row)
  const tag = row.result === 'PASS' ? 'PASS' : row.result
  console.log(`${tag} ${role.name} ${vp.name} ${row.route}${row.notes.length ? ` (${clean(row.notes.join('; '), 220)})` : ''}`)
}

async function runRole(browser, vp, role, inputs) {
  const rc = await newRoleCtx(browser, vp)
  try {
    try {
      await signIn(rc, role.loginPath, inputs.roles[role.key])
    } catch (e) {
      const msg = `sign-in failed for ${role.name} at ${vp.name}: ${clean(e?.message, 160)}`
      setupErrors.push(msg)
      results.push({ role: role.name, viewport: vp.name, route: 'sign-in', result: 'FAIL', notes: [msg], shot: null })
      console.log(`FAIL ${role.name} ${vp.name} sign-in`)
      return
    }
    let routes = role.routes
    if (role.key === 'driver') {
      const href = await rc.page.goto(`${APP}/driver/dashboard`, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT }).then(async () => {
        await rc.page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {})
        // The dashboard's "View Trip" control is a button that navigates (no href): click it and read the path.
        const viewTrip = rc.page.getByRole('button', { name: /View Trip/i })
        if ((await viewTrip.count()) > 0) {
          await viewTrip.first().click({ timeout: 8000 }).catch(() => {})
          await rc.page.waitForURL(/\/driver\/trip\//, { timeout: 8000 }).catch(() => {})
        }
        const p = new URL(rc.page.url()).pathname
        if (p.startsWith('/driver/trip/')) return p
        // Fallback: the dashboard may not list a trip that is already in transit. Ask PostgREST with the driver's own
        // session (read-only, token never printed) for an in-progress trip offer and open it by id.
        const tripId = await rc.page.evaluate(async ({ url, anon }) => {
          const key = Object.keys(localStorage).find((k) => /^sb-.*-auth-token$/.test(k))
          if (!key) return null
          let token = null
          try { token = JSON.parse(localStorage.getItem(key) || '{}').access_token || null } catch { token = null }
          if (!token) return null
          const r = await fetch(`${url}/rest/v1/job_offers?select=id&status=in.(accepted,pickup_arrived,in_transit,delivery_arrived)&order=created_at.desc&limit=1`, { headers: { apikey: anon, Authorization: `Bearer ${token}` } })
          if (!r.ok) return null
          const rows = await r.json()
          return Array.isArray(rows) && rows[0] ? rows[0].id : null
        }, { url: inputs.url, anon: inputs.anon })
        const forced = process.env.JOURNEY_DRIVER_TRIP_ID && /^[0-9a-f-]{36}$/i.test(process.env.JOURNEY_DRIVER_TRIP_ID) ? process.env.JOURNEY_DRIVER_TRIP_ID : null
        const finalId = tripId || forced
        return finalId ? `/driver/trip/${finalId}` : null
      })
      const trip = href
        ? { path: href, label: '/driver/trip/:jobId', check: TRIP_CHECK }
        : { path: '/driver/trip/:jobId', label: '/driver/trip/:jobId', skip: 'no assigned trip link on the staging driver dashboard' }
      routes = routes.map((r) => (r.path === '/driver/trip/:jobId' ? trip : r))
    }
    for (const route of routes) await runRoute(rc, role, vp, route)
  } finally {
    await rc.context.close().catch(() => {})
  }
}

/** Owner token against PostgREST: pan_number must be refused. The token is never printed or written. */
async function sensitiveColumnCheck(inputs) {
  const row = { role: 'owner', viewport: 'api', route: 'GET /rest/v1/drivers?select=pan_number', result: 'FAIL', notes: [], shot: null }
  try {
    const t = await fetch(`${inputs.url}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { apikey: inputs.anon, 'content-type': 'application/json' },
      body: JSON.stringify({ email: inputs.roles.owner.email, password: inputs.roles.owner.password }),
      signal: AbortSignal.timeout(30000),
    })
    const tj = await t.json().catch(() => ({}))
    if (t.status !== 200 || !tj.access_token) throw new Error(`owner API sign-in refused with HTTP ${t.status}`)
    const r = await fetch(`${inputs.url}/rest/v1/drivers?select=pan_number&limit=1`, {
      headers: { apikey: inputs.anon, Authorization: `Bearer ${tj.access_token}` },
      signal: AbortSignal.timeout(30000),
    })
    const text = await r.text()
    const code = /"code"\s*:\s*"([^"]+)"/.exec(text)?.[1] ?? ''
    let rows = null
    try {
      rows = JSON.parse(text)
    } catch {
      /* not JSON */
    }
    const denied = r.status === 401 || r.status === 403 || code === '42501' || /permission denied/i.test(text)
    if (denied) {
      row.result = 'PASS'
      row.notes.push(`refused: HTTP ${r.status}${code ? ` code ${code}` : ''}`)
    } else if (Array.isArray(rows) && rows.some((x) => x && 'pan_number' in x)) {
      row.notes.push(`LEAK: pan_number returned to the owner (HTTP ${r.status})`)
    } else if (Array.isArray(rows)) {
      row.notes.push(`HTTP ${r.status} with ${rows.length} row(s); no denial, column denial not proven`)
    } else {
      row.notes.push(`HTTP ${r.status}${code ? ` code ${code}` : ''}: not a 401/403/42501 refusal`)
    }
  } catch (e) {
    row.notes.push(clean(e?.message, 160))
  }
  results.push(row)
  console.log(`${row.result} owner api ${row.route} (${clean(row.notes.join('; '), 200)})`)
}

// ---------------------------------------------------------------------------------------------------------------
// evidence
// ---------------------------------------------------------------------------------------------------------------
function renderMarkdown(startedAt, finishedAt, axeNote) {
  const esc = (s) => clean(s, 400).replace(/\|/g, '/')
  const out = []
  out.push('# New screens journey (staging, real browser)')
  out.push('')
  out.push(`Started ${startedAt}, finished ${finishedAt}. Staging project ref \`${REF}\`. Origin \`${APP}\`.`)
  out.push('')
  out.push('## Method')
  out.push('')
  out.push(`- Viewports: ${VIEWPORTS.map((v) => `${v.name} ${v.width}x${v.height}`).join(', ')}.`)
  out.push('- Roles: owner (agency), staff, driver, admin. Signed in through the real login form each viewport.')
  out.push('- A route PASSes with no error banner, no "Something went wrong", no denial text (except the expected denied state for staff on finance pages), no uncaught page error, no console error and no Supabase HTTP 5xx or unexpected 4xx.')
  out.push('- Staff 4xx answers are recorded as notes, not failures (the staff scope is not known in advance).')
  out.push('- Vite HMR messages and "Failed to load resource" lines are recorded as browser notes; the Supabase HTTP log decides failures.')
  out.push('- Read-only: no download is clicked, no form is saved. The quote lookup is a read-only RPC.')
  out.push('- Not covered: CUSTOMER role, driver consent dialog, Tally/Busy file downloads.')
  if (axeNote) out.push(`- ${axeNote}`)
  out.push('')
  const counts = { PASS: 0, FAIL: 0, 'DATA-GAP': 0 }
  for (const r of results) counts[r.result] = (counts[r.result] ?? 0) + 1
  out.push('## Summary')
  out.push('')
  out.push(`PASS ${counts.PASS}, FAIL ${counts.FAIL}, DATA-GAP ${counts['DATA-GAP']}.`)
  out.push('')
  out.push('## Results')
  out.push('')
  out.push('| Role | Viewport | Route | Result | Detail | Screenshot |')
  out.push('| --- | --- | --- | --- | --- | --- |')
  for (const r of results) {
    const path = r.path && r.path !== r.route ? ` (landed ${r.path})` : ''
    out.push(`| ${r.role} | ${r.viewport} | \`${esc(r.route)}\`${path} | ${r.result} | ${esc(r.notes.join('; ') || 'ok')} | ${r.shot ? `\`${r.shot}\`` : 'none'} |`)
  }
  out.push('')
  out.push('## DATA-GAP (staging fixtures, not bugs)')
  out.push('')
  if (gaps.length) for (const g of gaps) out.push(`- ${esc(g)}`)
  else out.push('None.')
  out.push('')
  if (setupErrors.length) {
    out.push('## Setup errors')
    out.push('')
    for (const e of setupErrors) out.push(`- ${esc(e)}`)
    out.push('')
  }
  return out.join('\n')
}

// ---------------------------------------------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------------------------------------------
async function main() {
  const startedAt = new Date().toISOString()
  mkdirSync(dirname(OUT_MD), { recursive: true })
  let browser = null
  try {
    const inputs = loadInputs()
    SECRETS = [inputs.anon, ...Object.values(inputs.roles).flatMap((r) => [r.email, r.password])]
    viteChild = startVite(inputs)
    await waitHttp(APP, 150000, () => viteChild !== null && viteChild.exitCode === null)

    const { chromium } = await import('playwright')
    browser = await chromium.launch({ headless: true })

    const roles = [
      {
        key: 'owner',
        name: 'owner',
        loginPath: '/login?mode=agency',
        routes: AGENCY_ROUTES.map((path) => ({ path, check: CHECKS[path] })),
      },
      { key: 'staff', name: 'staff', loginPath: '/login', routes: AGENCY_ROUTES.map((path) => ({ path, check: null })) },
      {
        key: 'driver',
        name: 'driver',
        loginPath: '/login',
        routes: [{ path: '/driver/dashboard', check: CHECKS['/driver/dashboard'] }, { path: '/driver/trip/:jobId', check: TRIP_CHECK }],
      },
      {
        key: 'admin',
        name: 'admin',
        loginPath: '/login',
        routes: ['/admin/support-access', '/admin/drivers', '/admin/agencies'].map((path) => ({ path, check: CHECKS[path] })),
      },
    ]

    for (const vp of VIEWPORTS) {
      for (const role of roles) await runRole(browser, vp, role, inputs)
    }
    await sensitiveColumnCheck(inputs)
  } catch (e) {
    setupErrors.push(`setup: ${clean(e?.message, 200)}`)
    console.log(`FATAL ${clean(e?.message, 200)}`)
  } finally {
    if (browser) await browser.close().catch(() => {})
    killVite()
  }

  const finishedAt = new Date().toISOString()
  const md = renderMarkdown(startedAt, finishedAt, null) + '\n'
  // Defense in depth: no secret value may reach the evidence file.
  const leaks = SECRETS.filter((s) => s && s.length >= 6 && md.includes(s))
  if (leaks.length) throw new Error(`refusing to write evidence: ${leaks.length} secret value(s) found in output`)
  writeFileSync(OUT_MD, md)

  const fails = results.filter((r) => r.result === 'FAIL').length
  const pass = results.filter((r) => r.result === 'PASS').length
  console.log(`TOTAL pass=${pass} fail=${fails} data-gap=${results.filter((r) => r.result === 'DATA-GAP').length} setupErrors=${setupErrors.length}`)
  process.exitCode = fails || setupErrors.length ? 1 : 0
}

process.on('SIGINT', () => {
  killVite()
  process.exit(130)
})
process.on('SIGTERM', () => {
  killVite()
  process.exit(143)
})

main().catch((e) => {
  killVite()
  console.log(`FATAL ${clean(e?.message, 200)}`)
  process.exitCode = 1
})
