#!/usr/bin/env node
// Real-phone check of the driver screens on STAGING through the phone's own Chrome (Android, USB, adb).
//
//   1. start the frontend against staging on port 5197 (see scripts/staging/hosted_journey.browser.mjs for the env it uses)
//   2. adb reverse tcp:5197 tcp:5197   and   adb forward tcp:9222 localabstract:chrome_devtools_remote
//   3. open Chrome on the phone, then:  node scripts/staging/phone_journey.mjs
//
// Signs in as the throwaway staging driver (SMOKE_DRIVER_* from the git-ignored .env.staging.users), walks the driver
// pages, saves one screenshot per page to evidence/phone/ and prints PASS/FAIL per step. Typed values never appear in a
// screenshot: the login form is not captured. Nothing is written to the database.
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const here = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(here, '..', '..')
const require = createRequire(join(REPO, 'package.json'))
const { chromium } = require('playwright')

function loadEnv(file) {
  const out = {}
  for (const line of readFileSync(join(REPO, file), 'utf8').split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim())
    if (m) out[m[1]] = m[2]
  }
  return out
}

const BASE = process.env.PHONE_APP_URL || 'http://localhost:5197'
const users = loadEnv('.env.staging.users')
const outDir = join(REPO, 'evidence', 'phone')
mkdirSync(outDir, { recursive: true })

const results = []
const record = (status, id, detail) => {
  results.push({ status, id, detail })
  console.log(`${status.padEnd(4)} ${id}  ${detail}`)
}

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222')
const context = browser.contexts()[0]
const page = await context.newPage()
const bad = []
page.on('response', (r) => {
  if (r.status() >= 400 && /supabase\.co/.test(r.url())) bad.push(`${r.status()} ${new URL(r.url()).pathname}`)
})
const consoleErrors = []
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 160)) })

try {
  const vp = await page.evaluate(() => ({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio, touch: navigator.maxTouchPoints, ua: navigator.userAgent.slice(0, 80) }))
  record('INFO', 'device', `${vp.w}x${vp.h} @${vp.dpr}, touch points ${vp.touch}`)

  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.getByPlaceholder('your@email.com or login ID').fill(users.SMOKE_DRIVER_EMAIL)
  await page.getByPlaceholder('Enter your password').fill(users.SMOKE_DRIVER_PASSWORD)
  await page.getByPlaceholder('Enter your password').press('Enter')
  await page.waitForURL((u) => !/\/login/.test(u.pathname), { timeout: 60000 }).catch(() => {})
  await page.waitForTimeout(4000)
  record(/\/login/.test(new URL(page.url()).pathname) ? 'FAIL' : 'PASS', 'sign-in', `landed on ${new URL(page.url()).pathname}`)

  for (const [id, path, expect] of [
    ['dashboard', '/driver/dashboard', /Today|Offline|Online/i],
    ['earnings', '/driver/earnings', /Earnings/i],
    ['history', '/driver/history', /Trip History/i],
    ['kyc', '/driver/kyc', /Documents|KYC/i],
    ['profile', '/driver/profile', /DRIVER PROFILE|Profile/i],
  ]) {
    await page.goto(`${BASE}${path}`, { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.waitForTimeout(5000)
    const text = (await page.locator('body').innerText()).replace(/\s+/g, ' ')
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)
    await page.screenshot({ path: join(outDir, `phone-${id}.png`) })
    record(expect.test(text) && !overflow ? 'PASS' : 'FAIL', id, `${expect.test(text) ? 'content ok' : 'expected text missing'}; ${overflow ? 'HORIZONTAL SCROLL' : 'no horizontal scroll'}`)
  }
  record(bad.length ? 'FAIL' : 'PASS', 'backend-requests', bad.length ? bad.slice(0, 5).join(', ') : 'no 4xx/5xx from Supabase')
  record('INFO', 'console-errors', String(consoleErrors.length))
} catch (e) {
  record('FAIL', 'script', String(e.message).split('\n')[0].slice(0, 200))
} finally {
  await page.close().catch(() => {})
  await browser.close().catch(() => {})
}
writeFileSync(join(outDir, 'phone-journey.json'), JSON.stringify({ at: new Date().toISOString(), results }, null, 2))
process.exit(results.some((r) => r.status === 'FAIL') ? 1 : 0)
