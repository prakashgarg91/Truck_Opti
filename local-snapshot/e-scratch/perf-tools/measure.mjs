// Slow 4G + 4x CPU throttle measurement for TruckOpti preview build.
// Only the local preview origin and the Google Fonts CDN are allowed; every other
// request (Supabase/example.invalid, Sentry, Razorpay, Maps, etc.) is aborted so no
// hosted backend is contacted.
import { createRequire } from 'node:module';
import fs from 'node:fs';

const require = createRequire('D:/Github/Truck_Opti/package.json');
const { chromium, devices } = require('playwright');

const ORIGIN = 'http://127.0.0.1:4173';
const ROUTES = ['/', '/login'];
const RUNS = 3;
const ALLOWED_HOSTS = new Set(['127.0.0.1:4173', 'fonts.googleapis.com', 'fonts.gstatic.com']);

// Lighthouse "Slow 4G" profile: 150 ms RTT, 1.6 Mbps down, 750 kbps up.
const NET = { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 };
const CPU_RATE = 4;

const initScript = () => {
  window.__perf = { fcp: null, lcp: null, longTasks: [], longTaskTotal: 0 };
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) if (e.name === 'first-contentful-paint') window.__perf.fcp = e.startTime;
    }).observe({ type: 'paint', buffered: true });
  } catch (_) {}
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) window.__perf.lcp = { t: e.startTime, size: e.size, tag: e.element ? e.element.tagName : null };
    }).observe({ type: 'largest-contentful-paint', buffered: true });
  } catch (_) {}
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        window.__perf.longTasks.push(Math.round(e.duration));
        window.__perf.longTaskTotal += e.duration;
      }
    }).observe({ type: 'longtask', buffered: true });
  } catch (_) {}
};

function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

async function runOnce(browser, route) {
  const context = await browser.newContext({ ...devices['Pixel 5'], serviceWorkers: 'block' });
  const blocked = [];
  const requests = new Map();
  let bytes = 0;
  await context.route('**/*', (r) => {
    const u = new URL(r.request().url());
    if (u.protocol === 'data:' || ALLOWED_HOSTS.has(u.host)) return r.continue();
    blocked.push(u.host);
    return r.abort();
  });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', NET);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU_RATE });
  cdp.on('Network.requestWillBeSent', (e) => { if (!e.request.url.startsWith('data:')) requests.set(e.requestId, e.request.url); });
  cdp.on('Network.loadingFinished', (e) => { bytes += e.encodedDataLength; });
  await page.addInitScript(initScript);

  const t0 = Date.now();
  await page.goto(ORIGIN + route, { waitUntil: 'load', timeout: 240000 });
  const loadMs = Date.now() - t0;
  await page.waitForTimeout(6000);
  const perf = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0];
    return { ...window.__perf, domContentLoaded: nav.domContentLoadedEventEnd, load: nav.loadEventEnd };
  });
  await page.waitForTimeout(1000);
  const out = {
    route,
    fcpMs: perf.fcp == null ? null : Math.round(perf.fcp),
    lcpMs: perf.lcp ? Math.round(perf.lcp.t) : null,
    lcpTag: perf.lcp ? perf.lcp.tag : null,
    loadEventMs: Math.round(perf.load),
    domContentLoadedMs: Math.round(perf.domContentLoaded),
    wallLoadMs: loadMs,
    transferBytes: bytes,
    requests: requests.size,
    blockedHosts: [...new Set(blocked)],
    blockedCount: blocked.length,
    longTaskCount: perf.longTasks.length,
    longTaskTotalMs: Math.round(perf.longTaskTotal),
    longTaskMaxMs: perf.longTasks.length ? Math.max(...perf.longTasks) : 0,
    title: await page.title(),
    bodyTextLen: await page.evaluate(() => document.body.innerText.trim().length),
  };
  await context.close();
  return out;
}

const browser = await chromium.launch();
const results = {};
for (const route of ROUTES) {
  results[route] = [];
  for (let i = 0; i < RUNS; i++) {
    const r = await runOnce(browser, route);
    console.log(JSON.stringify(r));
    results[route].push(r);
  }
}
await browser.close();

const summary = {};
for (const route of ROUTES) {
  const rs = results[route];
  summary[route] = {
    runs: rs.length,
    medianFcpMs: median(rs.map((r) => r.fcpMs ?? 0)),
    medianLcpMs: median(rs.map((r) => r.lcpMs ?? 0)),
    medianLoadEventMs: median(rs.map((r) => r.loadEventMs)),
    medianTransferKiB: +(median(rs.map((r) => r.transferBytes)) / 1024).toFixed(1),
    medianRequests: median(rs.map((r) => r.requests)),
    medianLongTaskCount: median(rs.map((r) => r.longTaskCount)),
    medianLongTaskTotalMs: median(rs.map((r) => r.longTaskTotalMs)),
    medianLongTaskMaxMs: median(rs.map((r) => r.longTaskMaxMs)),
  };
}
fs.writeFileSync(process.env.OUT || 'E:/scratch/perf-tools/results.json', JSON.stringify({ results, summary }, null, 2));
console.log('SUMMARY', JSON.stringify(summary, null, 2));
