#!/usr/bin/env node
/**
 * Automated WCAG 2.1 AA accessibility audit (axe-core) against the HOSTED STAGING Supabase project
 * (ref ydkhgclfjdksicpwqzmw). Read-only: sign-ins and page loads, no form is submitted.
 *
 *   node scripts/staging/a11y_audit.browser.mjs
 *
 * What it does:
 *   - refuses to run unless the staging URL is https://ydkhgclfjdksicpwqzmw.supabase.co
 *   - starts vite on port 5301 (cwd frontend/) with the staging VITE_* values; kills the vite tree at the end
 *   - for 390x844 (mobile) and 1280x900 (desktop): audits public pages anonymously, then signs in as the
 *     OWNER (agency), DRIVER and ADMIN staging users through the real login form and audits their pages
 *   - runs axe-core (tags wcag2a, wcag2aa, wcag21aa, best-practice) on every page
 *   - keyboard checks per page: document title, lang, a main landmark or skip link, and a visible focus
 *     indicator (computed outline or box-shadow) on the first 15 tab stops
 *   - writes evidence/launch/a11y-audit.json (machine readable) and evidence/launch/a11y-audit.md
 *
 * Inputs (git-ignored, read from the checkout root that runs this script; values are never printed or written):
 *   .env.staging        STAGING_SUPABASE_URL, STAGING_SUPABASE_ANON_KEY
 *   .env.staging.users  SMOKE_OWNER_EMAIL/_PASSWORD, SMOKE_DRIVER_*, SMOKE_ADMIN_*
 *
 * Exit code 1 when any page could not be audited (setup or sign-in failure); violations alone do not fail the run,
 * they are the audit output.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(here, '..', '..')
const REF = 'ydkhgclfjdksicpwqzmw'
const PRIMARY_ENV = join(REPO, '.env.staging')
const PRIMARY_USERS = join(REPO, '.env.staging.users')
const AXE_SRC_PATH = process.env.AXE_CORE_PATH || join(REPO, 'node_modules', 'axe-core', 'axe.min.js')
const PORT = 5301
const APP = `http://localhost:${PORT}`
const OUT_DIR = join(REPO, 'evidence', 'launch')
const NAV_TIMEOUT = 60000
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice']
const TAB_STOPS = 15
const SNIPPET_MAX = 220
const VIEWPORTS = [
  { name: 'mobile', width: 390, height: 844 },
  { name: 'desktop', width: 1280, height: 900 },
]
const PUBLIC_PAGES = ['/', '/login', '/pricing', '/terms', '/privacy', '/contact']
const AGENCY_PAGES = [
  '/agency/dashboard',
  '/agency/fleet',
  '/agency/drivers',
  '/agency/jobs',
  '/agency/fuel',
  '/agency/tyres',
  '/agency/expenses',
  '/agency/invoices',
  '/agency/payroll',
  '/agency/reports',
  '/agency/availability',
  '/agency/routes',
  '/agency/orders/import',
]
const DRIVER_PAGES = ['/driver/dashboard', '/driver/trip', '/driver/earnings', '/driver/profile']
const ADMIN_PAGES = ['/admin', '/admin/agencies']
const ROLES = [
  { key: 'owner', name: 'agency-owner', loginPath: '/login?mode=agency', pages: AGENCY_PAGES },
  { key: 'driver', name: 'driver', loginPath: '/login', pages: DRIVER_PAGES },
  { key: 'admin', name: 'admin', loginPath: '/login', pages: ADMIN_PAGES },
]
const IMPACT_RANK = { critical: 0, serious: 1, moderate: 2, minor: 3, unknown: 4 }

let SECRETS = []
let viteChild = null
const skipped = []
const setupErrors = []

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
  if (!url.includes(REF) || host !== `${REF}.supabase.co`) throw new Error(`refusing to run: staging URL is not project ${REF}`)
  if (!anon) throw new Error('STAGING_SUPABASE_ANON_KEY is missing in the staging env file')
  const users = parseEnvFile(PRIMARY_USERS)
  const who = (role) => ({ email: users[`SMOKE_${role}_EMAIL`] ?? '', password: users[`SMOKE_${role}_PASSWORD`] ?? '' })
  const roles = { owner: who('OWNER'), driver: who('DRIVER'), admin: who('ADMIN') }
  for (const [name, r] of Object.entries(roles)) {
    if (!r.email || !r.password) throw new Error(`SMOKE_${name.toUpperCase()}_EMAIL or _PASSWORD is missing`)
  }
  return { url, anon, host, roles }
}

/** Removes every secret value (anon key, passwords, login emails) from a string. */
function redact(s) {
  let t = String(s ?? '')
  for (const v of SECRETS) if (v && v.length >= 6) t = t.split(v).join('[redacted]')
  return t
}

/** Collapses whitespace, redacts, truncates. Used for every text field that reaches the evidence files. */
function clean(s, max = 200) {
  return redact(String(s ?? '')).replace(/\s+/g, ' ').trim().slice(0, max)
}

/** axe html snippet: drop attribute values (they can hold typed or prefilled data) before redacting. */
function sanitizeHtml(html) {
  return clean(String(html ?? '').replace(/\s(value|placeholder)="[^"]*"/g, ''), SNIPPET_MAX)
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
async function newCtx(browser, viewport) {
  const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, locale: 'en-IN' })
  const page = await context.newPage()
  return { context, page, viewport: viewport.name }
}

async function signIn(ctx, loginPath, who) {
  const p = ctx.page
  await p.goto(`${APP}${loginPath}`, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT })
  await p.getByPlaceholder('your@email.com or login ID').fill(who.email, { timeout: NAV_TIMEOUT })
  await p.getByPlaceholder('Enter your password').fill(who.password, { timeout: NAV_TIMEOUT })
  await p.getByRole('button', { name: /sign in with password/i }).click({ timeout: NAV_TIMEOUT })
  try {
    await p.waitForURL((u) => !/^\/(login|otp|auth)(\/|$)/.test(u.pathname), { timeout: NAV_TIMEOUT })
  } catch {
    const body = await p.evaluate(() => document.body.innerText).catch(() => '')
    throw new Error(`still on ${new URL(p.url()).pathname} after sign-in; page text: "${clean(body, 120)}"`)
  }
  await p.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {})
}

// axe is injected once per page load from the clone's own node_modules copy
const AXE_SRC = readFileSync(AXE_SRC_PATH, 'utf8')

/** Runs axe on the current page and returns violations only (passes and incomplete are counted, not stored). */
async function runAxe(page) {
  await page.addScriptTag({ content: AXE_SRC })
  return page.evaluate(async (tags) => {
    const r = await window.axe.run(document, { runOnly: { type: 'tag', values: tags } })
    return {
      version: window.axe.version,
      violations: r.violations.map((v) => ({
        id: v.id,
        impact: v.impact || 'unknown',
        help: v.help,
        tags: v.tags.filter((t) => /^wcag|^best-practice$/.test(t)),
        nodes: v.nodes.length,
        selector: (v.nodes[0]?.target ?? []).join(' '),
        html: v.nodes[0]?.html ?? '',
      })),
      passes: r.passes.length,
      incomplete: r.incomplete.length,
    }
  }, AXE_TAGS)
}

/** Page-level landmark checks: title, lang, main landmark, skip link. */
async function landmarkChecks(page) {
  return page.evaluate(() => {
    const links = [...document.querySelectorAll('a[href^="#"]')]
    return {
      title: (document.title || '').trim(),
      lang: (document.documentElement.getAttribute('lang') || '').trim(),
      hasMain: !!document.querySelector('main, [role="main"]'),
      skipLink: links.some((a) => /skip|jump to|main content/i.test(a.textContent || '')),
    }
  })
}

/** Tab through the first TAB_STOPS focus stops and read the computed focus indicator of each. */
async function focusWalk(page) {
  await page.evaluate(() => {
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur()
    window.scrollTo(0, 0)
  })
  const stops = []
  for (let i = 0; i < TAB_STOPS; i++) {
    await page.keyboard.press('Tab')
    const s = await page.evaluate(() => {
      const el = document.activeElement
      if (!el || el === document.body || el === document.documentElement) return { none: true }
      const cs = getComputedStyle(el)
      const outlineOk = cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0
      const shadowOk = !!cs.boxShadow && cs.boxShadow !== 'none'
      const tag = el.tagName.toLowerCase()
      const id = el.id ? `#${el.id}` : ''
      const cls = (typeof el.className === 'string' ? el.className : '')
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((c) => `.${c.replace(/[^\w-]/g, '')}`)
        .join('')
      const label = (el.getAttribute('aria-label') || el.innerText || el.getAttribute('alt') || '').trim().slice(0, 40)
      return {
        tag,
        selector: `${tag}${id}${cls}`,
        label,
        visibleFocus: outlineOk || shadowOk,
        outline: `${cs.outlineStyle} ${cs.outlineWidth}`,
      }
    })
    stops.push(s)
  }
  const real = stops.filter((s) => !s.none)
  const missing = real.filter((s) => !s.visibleFocus)
  return {
    tabStops: TAB_STOPS,
    focusable: real.length,
    visibleFocus: real.length - missing.length,
    missingFocus: missing.length,
    missingSamples: missing.slice(0, 5).map((s) => ({ selector: clean(s.selector, 120), label: clean(s.label, 40), outline: s.outline })),
  }
}

/** Audits one page in the given context. Never throws: every failure becomes a record. */
async function auditPage(ctx, route, role, viewport) {
  const rec = { role, viewport, route, path: route, redirected: false, status: 'audited' }
  const page = ctx.page
  try {
    await page.goto(`${APP}${route}`, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT })
    await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {})
    await page.waitForTimeout(800)
  } catch (e) {
    rec.status = 'error'
    rec.error = clean(e?.message, 160)
    return rec
  }
  const finalPath = new URL(page.url()).pathname
  rec.path = finalPath
  rec.redirected = finalPath !== route
  try {
    const ax = await runAxe(page)
    rec.axeVersion = ax.version
    rec.violations = ax.violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      help: clean(v.help, 140),
      tags: v.tags,
      nodes: v.nodes,
      selector: clean(redact(v.selector), 160),
      html: sanitizeHtml(v.html),
    }))
    rec.axePasses = ax.passes
    rec.axeIncomplete = ax.incomplete
  } catch (e) {
    rec.status = 'error'
    rec.error = `axe: ${clean(e?.message, 140)}`
    return rec
  }
  try {
    rec.landmarks = await landmarkChecks(page)
    rec.keyboard = await focusWalk(page)
  } catch (e) {
    rec.keyboardError = clean(e?.message, 140)
  }
  return rec
}

/** Finds a driver trip route on the driver dashboard. Returns the concrete path or null. */
async function resolveTripPath(ctx) {
  await ctx.page.goto(`${APP}/driver/dashboard`, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT })
  await ctx.page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {})
  const href = await ctx.page.evaluate(() => document.querySelector('a[href^="/driver/trip/"]')?.getAttribute('href') ?? null)
  return href
}

// ---------------------------------------------------------------------------------------------------------------
// aggregation
// ---------------------------------------------------------------------------------------------------------------
function aggregate(pages) {
  const rules = new Map()
  for (const r of pages) {
    for (const v of r.violations ?? []) {
      let g = rules.get(v.id)
      if (!g) {
        g = { id: v.id, impact: v.impact, help: v.help, tags: v.tags, instances: 0, pagesAffected: new Set(), example: null }
        rules.set(v.id, g)
      }
      if ((IMPACT_RANK[v.impact] ?? 9) < (IMPACT_RANK[g.impact] ?? 9)) g.impact = v.impact
      g.instances += v.nodes
      g.pagesAffected.add(`${r.role} ${r.viewport} ${r.path}`)
      if (!g.example) g.example = { role: r.role, viewport: r.viewport, page: r.path, selector: v.selector, html: v.html }
    }
  }
  return [...rules.values()]
    .map((g) => ({ ...g, pagesAffected: [...g.pagesAffected].sort() }))
    .sort((a, b) => (IMPACT_RANK[a.impact] ?? 9) - (IMPACT_RANK[b.impact] ?? 9) || b.instances - a.instances || a.id.localeCompare(b.id))
}

function countByImpact(pages) {
  const instances = { critical: 0, serious: 0, moderate: 0, minor: 0, unknown: 0 }
  const rules = { critical: new Set(), serious: new Set(), moderate: new Set(), minor: new Set(), unknown: new Set() }
  for (const r of pages) {
    for (const v of r.violations ?? []) {
      instances[v.impact] = (instances[v.impact] ?? 0) + v.nodes
      ;(rules[v.impact] ??= new Set()).add(v.id)
    }
  }
  return {
    instances,
    rules: Object.fromEntries(Object.entries(rules).map(([k, s]) => [k, s.size])),
  }
}

function keyboardSummary(pages) {
  const audited = pages.filter((p) => p.status === 'audited')
  const issues = []
  for (const p of audited) {
    const where = `${p.role} ${p.viewport} ${p.path}`
    if (p.landmarks) {
      if (!p.landmarks.title) issues.push({ where, issue: 'document has no title' })
      if (!p.landmarks.lang) issues.push({ where, issue: 'html element has no lang' })
      if (!p.landmarks.hasMain && !p.landmarks.skipLink) issues.push({ where, issue: 'no main landmark and no skip link' })
    }
    if (p.keyboard && p.keyboard.missingFocus > 0) {
      issues.push({ where, issue: `no visible focus on ${p.keyboard.missingFocus} of ${p.keyboard.focusable} tab stops`, samples: p.keyboard.missingSamples })
    }
  }
  return {
    pagesChecked: audited.length,
    pagesWithKeyboardIssues: new Set(issues.map((i) => i.where)).size,
    issues,
  }
}

// ---------------------------------------------------------------------------------------------------------------
// outputs
// ---------------------------------------------------------------------------------------------------------------
function buildReport(pages, startedAt, axeVersion) {
  const byRule = aggregate(pages)
  return {
    generated_at: startedAt,
    finished_at: new Date().toISOString(),
    staging_project_ref: REF,
    app_origin: APP,
    method: {
      standard: 'WCAG 2.1 AA',
      axe_tags: AXE_TAGS,
      axe_version: axeVersion,
      viewports: VIEWPORTS,
      roles: ['anonymous', ...ROLES.map((r) => r.name)],
      tab_stops_checked: TAB_STOPS,
      notes: [
        'axe "incomplete" results (needs manual review) are counted per page but not listed as violations.',
        'Focus visibility is computed from the focused element outline or box-shadow after a keyboard Tab press.',
        'Only the first screen state of each page is audited; modals, menus and data-dependent empty or error states are not exercised.',
        'A redirected page is audited where it lands and flagged; a redirect for a signed-in role can mean the role lacks access.',
      ],
    },
    counts: {
      pages_audited: pages.filter((p) => p.status === 'audited').length,
      pages_errored: pages.filter((p) => p.status === 'error').length,
      pages_redirected: pages.filter((p) => p.redirected).length,
      violations_by_impact: countByImpact(pages),
    },
    by_rule: byRule,
    keyboard: keyboardSummary(pages),
    skipped,
    setup_errors: setupErrors,
    pages: pages.map((p) => ({
      role: p.role,
      viewport: p.viewport,
      route: p.route,
      path: p.path,
      redirected: p.redirected,
      status: p.status,
      error: p.error,
      keyboardError: p.keyboardError,
      violation_count: (p.violations ?? []).length,
      violations: p.violations ?? [],
      axe_passes: p.axePasses,
      axe_incomplete: p.axeIncomplete,
      landmarks: p.landmarks,
      keyboard: p.keyboard,
    })),
  }
}

function renderMarkdown(report) {
  const rows = (cells) => `| ${cells.join(' | ')} |`
  const out = []
  out.push('# Accessibility audit: staging (WCAG 2.1 AA, axe-core)')
  out.push('')
  out.push(`Generated: ${report.generated_at} (finished ${report.finished_at}). Staging project ref \`${report.staging_project_ref}\`. Origin \`${report.app_origin}\`.`)
  out.push('')
  out.push('## Method')
  out.push('')
  out.push(`- axe-core ${report.method.axe_version}, tags ${report.method.axe_tags.map((t) => `\`${t}\``).join(', ')}.`)
  out.push(`- Viewports: ${report.method.viewports.map((v) => `${v.name} ${v.width}x${v.height}`).join(', ')}.`)
  out.push(`- Roles: ${report.method.roles.join(', ')}. Keyboard: first ${report.method.tab_stops_checked} tab stops per page.`)
  for (const n of report.method.notes) out.push(`- ${n}`)
  out.push('')
  out.push('## Counts')
  out.push('')
  out.push(rows(['Impact', 'Rules', 'Instances (nodes)']))
  out.push(rows(['---', '---', '---']))
  for (const k of ['critical', 'serious', 'moderate', 'minor', 'unknown']) {
    out.push(rows([k, report.counts.violations_by_impact.rules[k], report.counts.violations_by_impact.instances[k]]))
  }
  out.push('')
  out.push(`Pages audited: ${report.counts.pages_audited} (errored: ${report.counts.pages_errored}, redirected: ${report.counts.pages_redirected}). Keyboard issue entries: ${report.keyboard.issues.length} across ${report.keyboard.pagesWithKeyboardIssues} page(s).`)
  out.push('')
  out.push('## Violations grouped by rule')
  out.push('')
  out.push(rows(['Impact', 'Rule', 'Help', 'Instances', 'Pages', 'Example selector (page, viewport)']))
  out.push(rows(['---', '---', '---', '---', '---', '---']))
  for (const g of report.by_rule) {
    out.push(
      rows([
        g.impact,
        `\`${g.id}\``,
        g.help,
        g.instances,
        g.pagesAffected.length,
        `\`${clean(g.example.selector, 90).replace(/\|/g, '/')}\` (${g.example.page}, ${g.example.viewport})`,
      ]),
    )
  }
  out.push('')
  out.push('## Per page')
  out.push('')
  out.push(rows(['Role', 'Viewport', 'Route', 'Final path', 'Status', 'Violations', 'Keyboard: missing focus', 'Title / lang / main-or-skip']))
  out.push(rows(['---', '---', '---', '---', '---', '---', '---', '---']))
  for (const p of report.pages) {
    const kb = p.keyboard
    const lm = p.landmarks
    out.push(
      rows([
        p.role,
        p.viewport,
        p.route,
        p.path + (p.redirected ? ' (redirected)' : ''),
        p.status + (p.error ? `: ${clean(p.error, 80).replace(/\|/g, '/')}` : ''),
        p.violation_count,
        kb ? `${kb.missingFocus} of ${kb.focusable}` : 'n/a',
        lm ? `${lm.title ? 'yes' : 'NO'} / ${lm.lang || 'NO'} / ${lm.hasMain || lm.skipLink ? 'yes' : 'NO'}` : 'n/a',
      ]),
    )
  }
  out.push('')
  if (report.skipped.length) {
    out.push('## Skipped')
    out.push('')
    for (const s of report.skipped) out.push(`- ${s.role} ${s.viewport} ${s.route}: ${s.reason}`)
    out.push('')
  }
  if (report.setup_errors.length) {
    out.push('## Setup errors')
    out.push('')
    for (const e of report.setup_errors) out.push(`- ${e}`)
    out.push('')
  }
  return out.join('\n')
}

// ---------------------------------------------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------------------------------------------
async function main() {
  const startedAt = new Date().toISOString()
  mkdirSync(OUT_DIR, { recursive: true })
  const pages = []
  let browser = null
  let axeVersion = ''
  try {
    const inputs = loadInputs()
    SECRETS = [inputs.anon, ...Object.values(inputs.roles).flatMap((r) => [r.email, r.password])]
    viteChild = startVite(inputs)
    await waitHttp(APP, 150000, () => viteChild !== null && viteChild.exitCode === null)

    const { chromium } = await import('playwright')
    browser = await chromium.launch({ headless: true })

    for (const vp of VIEWPORTS) {
      // public pages, anonymous
      const anon = await newCtx(browser, vp)
      try {
        for (const route of PUBLIC_PAGES) {
          const rec = await auditPage(anon, route, 'anonymous', vp.name)
          pages.push(rec)
          console.log(`${rec.status.toUpperCase()} anonymous ${vp.name} ${route} -> ${rec.path} violations=${rec.violations?.length ?? '-'}`)
          axeVersion ||= rec.axeVersion ?? ''
        }
      } finally {
        await anon.context.close()
      }

      for (const role of ROLES) {
        const ctx = await newCtx(browser, vp)
        try {
          await signIn(ctx, role.loginPath, inputs.roles[role.key])
        } catch (e) {
          const msg = clean(e?.message, 200)
          setupErrors.push(`sign-in failed for ${role.name} at ${vp.name}: ${msg}`)
          console.log(`SETUP-FAIL ${role.name} ${vp.name} sign-in`)
          await ctx.context.close()
          continue
        }
        try {
          let routes = role.pages
          if (role.key === 'driver') {
            const trip = await resolveTripPath(ctx)
            if (trip) {
              routes = routes.map((r) => (r === '/driver/trip' ? trip : r))
            } else {
              routes = routes.filter((r) => r !== '/driver/trip')
              skipped.push({ role: role.name, viewport: vp.name, route: '/driver/trip/:jobId', reason: 'no assigned trip link on the staging driver dashboard' })
            }
          }
          for (const route of routes) {
            const rec = await auditPage(ctx, route, role.name, vp.name)
            pages.push(rec)
            console.log(`${rec.status.toUpperCase()} ${role.name} ${vp.name} ${route} -> ${rec.path} violations=${rec.violations?.length ?? '-'}`)
            axeVersion ||= rec.axeVersion ?? ''
          }
        } finally {
          await ctx.context.close()
        }
      }
    }
  } catch (e) {
    setupErrors.push(`setup: ${clean(e?.message, 200)}`)
    console.log(`SETUP-FAIL ${clean(e?.message, 200)}`)
  } finally {
    if (browser) await browser.close().catch(() => {})
    killVite()
  }

  const report = buildReport(pages, startedAt, axeVersion)
  const jsonText = JSON.stringify(report, null, 2) + '\n'
  // Defense in depth: nothing that matches a secret value may reach the evidence files.
  const leaks = SECRETS.filter((s) => s && s.length >= 6 && jsonText.includes(s))
  if (leaks.length) throw new Error(`refusing to write evidence: ${leaks.length} secret value(s) found in output`)
  writeFileSync(join(OUT_DIR, 'a11y-audit.json'), jsonText)
  writeFileSync(join(OUT_DIR, 'a11y-audit.md'), renderMarkdown(report) + '\n')

  const c = report.counts.violations_by_impact
  console.log(
    `TOTAL pages=${report.counts.pages_audited} errored=${report.counts.pages_errored} setupErrors=${setupErrors.length} ` +
      `critical=${c.instances.critical} serious=${c.instances.serious} moderate=${c.instances.moderate} minor=${c.instances.minor}`,
  )
  process.exitCode = setupErrors.length || report.counts.pages_errored ? 1 : 0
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
