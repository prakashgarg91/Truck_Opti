import { createRequire } from 'node:module';
const require = createRequire('D:/Github/Truck_Opti/package.json');
const { chromium } = require('playwright');
const ROUTES = ['/', '/login', '/pricing', '/terms', '/contact', '/driver/register', '/agency/register', '/packing', '/routes'];
const ALLOWED = new Set(['127.0.0.1:4173', 'fonts.googleapis.com', 'fonts.gstatic.com']);
const browser = await chromium.launch();
const out = {};
for (const route of ROUTES) {
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  await ctx.route('**/*', (r) => { const u = new URL(r.request().url()); if (u.protocol === 'data:' || ALLOWED.has(u.host)) return r.continue(); return r.abort(); });
  const page = await ctx.newPage();
  const errs = [];
  page.on('console', (m) => { if (m.type() === 'error') errs.push('console: ' + m.text().slice(0, 200)); });
  page.on('pageerror', (e) => errs.push('uncaught: ' + e.message.slice(0, 200)));
  let status = null;
  try { const resp = await page.goto('http://127.0.0.1:4173' + route, { waitUntil: 'load', timeout: 120000 }); status = resp && resp.status(); await page.waitForTimeout(3000); } catch (e) { errs.push('nav: ' + e.message.slice(0, 200)); }
  const chunk = errs.filter((e) => /dynamically imported module|Loading chunk|ChunkLoadError/i.test(e));
  out[route] = { finalUrl: page.url().replace('http://127.0.0.1:4173', ''), status, textLen: await page.evaluate(() => document.body.innerText.trim().length).catch(() => -1), chunkErrors: chunk.length, errors: errs };
  await ctx.close();
}
await browser.close();
console.log(JSON.stringify(out, null, 2));
