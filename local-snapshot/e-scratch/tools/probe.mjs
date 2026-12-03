import { spawn, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { chromium } from 'playwright'
const REPO = 'E:/scratch/truckopti-journey4'
const parse = (p) => Object.fromEntries(readFileSync(p, 'utf8').split(/\r?\n/).filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, '')] }))
const env = parse(`${REPO}/.env.staging`), users = parse(`${REPO}/.env.staging.users`)
const url = env.STAGING_SUPABASE_URL.replace(/\/+$/, '')
const vite = spawn('npx', ['vite', '--port', '5197', '--strictPort'], { cwd: `${REPO}/frontend`, env: { ...process.env, VITE_SUPABASE_URL: url, VITE_SUPABASE_ANON_KEY: env.STAGING_SUPABASE_ANON_KEY, VITE_AUTH_PASSWORD_ENABLED: 'true' }, shell: true, stdio: 'ignore', windowsHide: true })
const APP = 'http://localhost:5197'
for (let i = 0; i < 60; i++) { try { await fetch(APP); break } catch { await new Promise((r) => setTimeout(r, 1000)) } }
try {
  const browser = await chromium.launch({ headless: true })
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 850 }, locale: 'en-IN' })
  const p = await ctx.newPage()
  await p.goto(`${APP}/login?mode=agency`, { waitUntil: 'domcontentloaded' })
  await p.getByPlaceholder('your@email.com or login ID').fill(users.SMOKE_OWNER_EMAIL)
  await p.getByPlaceholder('Enter your password').fill(users.SMOKE_OWNER_PASSWORD)
  await p.getByRole('button', { name: /sign in with password/i }).click()
  await p.waitForURL((u) => !/^\/(login|otp|auth)(\/|$)/.test(u.pathname), { timeout: 60000 })
  await p.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {})
  console.log('URL after login', new URL(p.url()).pathname)
  const links = await p.evaluate(() => Array.from(document.querySelectorAll("aside *, nav *")).filter((e) => e.children.length === 0 && /^(Reports|Truck availability|Jobs|Drivers)$/.test(e.textContent.trim())).map((e) => `${e.tagName} role=${e.getAttribute("role")} ${e.closest("a")?"inA":""} ${e.closest("button")?"inBtn":""} vis=${e.offsetParent!==null} aside=${!!e.closest("aside")} path=${e.closest("a")?.getAttribute("href")}`))
  console.log(links.join('\n'))
  await p.locator("text=Truck availability").first().click().catch((e)=>console.log("click err", e.message.slice(0,120))); await p.waitForTimeout(3000); console.log("after click URL", new URL(p.url()).pathname);
  await p.waitForTimeout(4000)
  console.log('reports URL', new URL(p.url()).pathname, 'h1:', await p.evaluate(() => Array.from(document.querySelectorAll('h1')).map((h) => h.innerText).join(' / ')))
  console.log('tabs', await p.locator('[role=tab]').count(), 'loading', await p.getByTestId('reports-loading').count())
  console.log('body start', (await p.evaluate(() => document.body.innerText)).slice(0, 300).replace(/\n/g, ' | '))
  await browser.close()
} finally {
  spawnSync('taskkill', ['/pid', String(vite.pid), '/T', '/F'], { stdio: 'ignore' })
}
