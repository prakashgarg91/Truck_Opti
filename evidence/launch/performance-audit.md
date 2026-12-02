# Performance audit for launch on Indian mobile networks

Date: 2026-12-02. Scope: frontend production build at `frontend/` (commit `e32a70c0`, branch `main`).
Audit only: no application code was changed. Measurements were taken on a scratch clone.

## 1. Method

- Build: `npm run build` (`tsc && vite build`) with only dummy env values:
  `VITE_SUPABASE_URL=https://example.invalid`, `VITE_SUPABASE_ANON_KEY=dummy`. Build passed in 15.9 s.
- Sizes: Node `zlib.gzipSync(level 9)` over each file in `dist/assets`, and the entry closure computed from `dist/index.html`, the entry chunk's static `from"./..."` imports, and its `modulepreload` links.
- Chunk contents: Rollup module lists from a throwaway Vite config that reuses the repo's `manualChunks` (`generateBundle` `modules` and `renderedLength`). Rendered lengths are pre-minification, so use them for shares only.
- Browser: Playwright 1.59.0, loaded with `createRequire` from the repo root `node_modules` (read only). Chromium from the local Playwright cache.
- Emulation: Playwright `Pixel 5` device profile; `serviceWorkers: 'block'`; fresh browser context per run (no HTTP cache); CDP `Network.emulateNetworkConditions` with the Lighthouse Slow 4G profile (150 ms RTT, 1.6 Mbps down, 750 kbps up); CDP `Emulation.setCPUThrottlingRate` rate 4.
- Metrics: `PerformanceObserver` (buffered) for `paint` (FCP), `largest-contentful-paint`, and `longtask`. Transfer and request count from CDP `Network.loadingFinished` (`encodedDataLength`) and `Network.requestWillBeSent`. Load is `waitUntil: load` plus 6 s settle. 3 runs per route, median reported.
- Server: `vite preview` on `127.0.0.1:4173` only.
- Network allowlist during measurement: `127.0.0.1:4173`, `fonts.googleapis.com`, `fonts.gstatic.com`. Every other host was aborted before leaving the machine (the only one seen was `example.invalid`, on `/login`). No hosted backend was contacted.
- Scripts are kept outside the repo in `E:/scratch/perf-tools/` (`sizes.mjs`, `entry.mjs`, `precache.mjs`, `measure.mjs`, `urls.mjs`, `chunks.config.mjs`, `exp2.config.mjs`). Raw results: `E:/scratch/perf-tools/results.json` (baseline) and `results-exp2.json` (experiment).

Environment note: the E: drive had 0 bytes free when `frontend/node_modules` was being copied. The partial copy was deleted and `E:/scratch/truckopti-perf/frontend/node_modules` was linked (directory junction) to `D:/Github/Truck_Opti/frontend/node_modules`. The original was used read-only. The only write it saw was an empty `node_modules/.vite-temp` created by Vite's config loader, which was removed. E: has about 507 MB free after the partial copy was removed. No other files on E: were touched.

## 2. Bundle sizes (baseline, `npm run build`)

Totals over `dist/assets`:

| Set | Files | Raw | Gzip |
|---|---|---|---|
| JS | 114 | 5,379.0 KiB | 1,596.4 KiB |
| CSS | 1 | 142.97 KiB | 24.12 KiB |

Build-reported PWA precache: **121 entries, 2415.96 KiB**.

Largest 15 assets:

| # | Chunk | Raw KiB | Gzip KiB | Contents | On first paint of `/` or `/login`? |
|---|---|---|---|---|---|
| 1 | `three-vendor` | 1009.62 | 282.92 | three.js (about 1.30 MB rendered), react-dom, react-reconciler, @react-three/fiber, drei, three-stdlib, gainmap | **Yes** (static import plus modulepreload) |
| 2 | `excel-vendor` | 869.34 | 322.19 | xlsx-js-style, papaparse | No (lazy export pages) |
| 3 | `pdf-vendor` | 575.35 | 169.76 | jspdf (343 KB rendered), html2canvas (409 KB), pako, fast-png, fflate, iobuffer | **Yes** (static import plus modulepreload) |
| 4 | `index` (entry) | 549.28 | 155.40 | app shell, zod, Sentry, Supabase auth, react-router, Capacitor core, static auth pages | **Yes** |
| 5 | `pglite-vendor` | 520.20 | 127.08 | @electric-sql/pglite (local database) | No |
| 6 | `index.es` | 154.90 | 51.56 | shared chunk with core-js-style polyfill code, imports pdf-vendor | No |
| 7 | `GoogleMapView` | 153.98 | 34.34 | Google Maps wrapper | No |
| 8 | `map-vendor` | 151.12 | 43.89 | leaflet, react-leaflet | No |
| 9 | `index` (CSS) | 142.97 | 24.12 | global stylesheet | **Yes** (render-blocking) |
| 10 | `ui-vendor` | 44.58 | 14.82 | lucide-react, react-hot-toast | **Yes** |
| 11 | `AgencyOrderImportPage` | 43.63 | 13.82 | page code | No |
| 12 | `query-vendor` | 42.34 | 12.96 | @tanstack/react-query plus shared React pieces | **Yes** |
| 13 | `AgencyInvoicesPage` | 41.74 | 11.35 | page code | No |
| 14 | `DriverTripPage` | 40.46 | 10.94 | page code | No |
| 15 | `PackingPage` | 39.93 | 11.17 | page code (3D viewer is lazy inside it) | No |

What is inside the entry (rendered share, pre-minification, total about 1.49 MB): @supabase/* about 480 KB (auth-js 237 KB), zod 239 KB, @sentry/core plus browser about 300 KB, react-router 88 KB, static auth pages and layouts about 120 KB, Capacitor core 26 KB.

What is inside `three-vendor` (rendered, total about 1.81 MB): three 1,298 KB, react-dom 135 KB, three-stdlib 102 KB, react-reconciler 96 KB, @react-three/fiber 69 KB. React DOM and scheduler are in this chunk because of how `manualChunks` groups packages. The entry therefore imports the 1 MB three chunk even though only the packing 3D viewer (`TruckViewer`, lazy) uses three.

Why `pdf-vendor` is on first paint: the entry statically imports a symbol from it. The cause is shared module placement, not app code that calls jsPDF on load.

## 3. Initial transfer (first paint of `/` and `/login`)

Initial closure is index.html, entry chunk, the static import closure and the modulepreload links. Measured from `dist/`:

| Part | Gzip bytes |
|---|---|
| index.html | 1,151 |
| entry `index-BnOIoa2p.js` | 159,130 |
| `query-vendor` (preload) | 13,272 |
| `ui-vendor` (preload) | 15,174 |
| `three-vendor` (preload) | 289,708 |
| `pdf-vendor` (preload) | 173,839 |
| **HTML plus JS closure** | **652,274 B = 637.0 KiB** |
| CSS `index-BSo2VPms.css` | 24,703 |
| **Initial transfer, gzip** | **676,977 B = 661.1 KiB** (raw 2,424,425 B) |

Network list in the browser, same on `/` and `/login` (baseline, wire bytes): index 159,947; three-vendor 290,980; pdf-vendor 174,937; ui-vendor 15,696; query-vendor 13,660; CSS 25,333; Google Fonts CSS 1,469; Inter woff2 48,983. `/` also loads `LandingPage` (4.9 KB wire) because RoleHome renders the landing page for anonymous users. `/login` is a static route in `App.tsx`, so no extra chunk is needed.

Note: the sizes above are gzip. Cloudflare Pages usually serves Brotli for text, which is typically 15 to 20% smaller than gzip. That was not measured here.

## 4. Browser measurement (baseline build, Slow 4G, CPU 4x, Pixel 5 profile)

Per-run values, then median of 3.

| Route | Metric | Run 1 | Run 2 | Run 3 | **Median** |
|---|---|---|---|---|---|
| `/` | FCP | 5,384 | 8,912 | 4,592 | **5,384 ms** |
| `/` | LCP (element: H1) | 5,384 | 8,912 | 4,592 | **5,384 ms** |
| `/` | Load event | 4,135 | 4,578 | 3,906 | 4,135 ms |
| `/` | Transfer | 740,077 B | 740,077 B | 740,077 B | **722.7 KiB** |
| `/` | Requests | 11 | 11 | 11 | 11 |
| `/` | Long tasks (count, total ms, max ms) | 5, 1342, 489 | 8, 5783, 2438 | 4, 708, 298 | 5, 1342, 489 |
| `/login` | FCP | 4,280 | 4,172 | 4,116 | **4,172 ms** |
| `/login` | LCP (element: SPAN) | 4,368 | 4,240 | 4,180 | **4,240 ms** |
| `/login` | Load event | 3,881 | 3,864 | 3,804 | 3,864 ms |
| `/login` | Transfer | 735,165 B | 735,165 B | 725,067 B | **717.9 KiB** |
| `/login` | Requests | 12 | 12 | 12 | 12 |
| `/login` | Long tasks (count, total ms, max ms) | 4, 670, 271 | 3, 487, 221 | 3, 444, 231 | 3, 487, 231 |

Headline: **median LCP on Slow 4G is 5,384 ms on `/` and 4,240 ms on `/login`.** Run-to-run spread on `/` is wide (4.6 s to 8.9 s), driven by long main-thread tasks under 4x CPU throttling.

## 5. Experiment: remove the heavy manual chunks (not applied to the repo)

To estimate the value of quick win 1, I built `frontend/` with a throwaway config (`E:/scratch/perf-tools/exp2.config.mjs`). It keeps only the `query-vendor` and `ui-vendor` groups, leaves three, pdf, map, excel and pglite to Vite's default splitting, and drops the VitePWA plugin. Output went to `E:/scratch/exp2-dist`. It was measured with the same script and profile.

| Metric | Baseline | Experiment | Change |
|---|---|---|---|
| Initial JS gzip (closure) | 651,123 B (635.9 KiB) | 232,797 B (227.3 KiB) | -418,326 B (-64%) |
| Initial transfer gzip (HTML+CSS+JS) | 676,977 B (661.1 KiB) | 258,621 B (252.6 KiB) | -418,356 B (-62%) |
| Entry chunk gzip | 159,130 B | 204,351 B | +45 KB (react-dom and shared code move into the entry) |
| `/` FCP / LCP median | 5,384 / 5,384 ms | 2,380 / 2,380 ms | -3,004 ms (-56%) |
| `/` transfer median | 722.7 KiB | 309.3 KiB | -57% |
| `/` requests | 11 | 8 | -3 |
| `/login` FCP / LCP median | 4,172 / 4,240 ms | 2,076 / 2,148 ms | LCP -2,092 ms (-49%) |
| `/login` transfer median | 717.9 KiB | 304.5 KiB | -58% |

Caveat: this is a measurement of a modified build without the PWA plugin, so the SW precache changes are not included. The app was not exercised beyond the first paint, so lazy-route behaviour after the change (`/packing` 3D viewer, `/invoice` PDF, agency export pages, `/routes` maps) still needs a smoke test.

## 6. Public assets, PWA, fonts and headers

- **public/**: `pwa-192x192.png` 2.9 KB, `pwa-512x512.png` 8.4 KB, `apple-touch-icon.png` 2.7 KB, `favicon.ico` 2.2 KB, `truck-icon.svg` 0.4 KB, `manifest.webmanifest` 0.7 KB, `sitemap.xml`, `robots.txt`. Total images are small (27 KB PNG, 4 KB ICO). No image format or size issue on first paint. No WebP/AVIF needed for the icons.
- **Service worker precache**: 121 entries, 2415.96 KiB (build output). Of those, 109 JS files (about 2.25 MB raw) include every lazy page chunk. The precache excludes only three, excel, pdf, map and pglite vendor chunks. `sw-v2.js` is 30.8 KB.
- **Fonts**: not self-hosted. `index.html` lines 37 to 39 load Inter and Noto Sans Devanagari from `fonts.googleapis.com` with a render-blocking stylesheet, then `fonts.gstatic.com` for the woff2. Measured on `/`: CSS 1,469 B, Inter woff2 48,983 B. The Devanagari face is loaded only when used.
- **Cache headers** (`frontend/public/_headers`): `/assets/*` is `public, max-age=31536000, immutable` (correct for content-hashed files). `/index.html` is `no-cache` (correct). Gap: `/sw-v2.js` and `/manifest.webmanifest` have no explicit rule, so they get the host default. Low risk, but the service worker script should be `no-cache`.
- **CSP**: none, intentionally (see the comment in `_headers`).

## 7. Ranked quick wins

Ranked by expected first-paint impact. Measured items are marked; estimates are marked as such.

1. **Stop grouping three, pdf, map, excel and pglite into `manualChunks`.** File: `frontend/vite.config.ts`, `build.rollupOptions.output.manualChunks` (lines 176 to 184). Change: keep `query-vendor` and `ui-vendor` (or drop the object and let Vite split). Remove `three-vendor`, `map-vendor`, `pdf-vendor`, `excel-vendor` and `pglite-vendor`. **Measured**: initial JS gzip -418 KB (-64%); `/` LCP 5,384 to 2,380 ms; `/login` LCP 4,240 to 2,148 ms. Effort: small. Risk: low to medium (chunk boundaries only); needs a smoke test of the lazy routes and a rebuild with the real PWA config.

2. **Self-host Inter (Latin subset) and remove the Google Fonts stylesheet.** Files: `frontend/index.html` (lines 37 to 39 and the two preconnects), `frontend/src/index.css` (add `@font-face`), `frontend/public/fonts/` (woff2). Change: serve Inter from the same origin with `font-display: swap` and a `<link rel="preload">` for the Latin woff2. Saves two cross-origin connections (DNS, TLS, round trips at 150 ms RTT) on the render-blocking path. **Estimate**: 0.3 to 0.6 s earlier FCP on `/` and `/login` (not measured in isolation).

3. **Move zod and Sentry off the entry for `/`.** Files: `frontend/src/App.tsx` (static imports of auth pages, lines 12 to 17), `frontend/src/utils/validators.ts` (zod import), `frontend/src/main.tsx` line 17 (`initMonitoring()`). Change: lazy-load the auth pages (`React.lazy`); defer `initMonitoring()` with a dynamic import after first render. zod and Sentry are about 36% of the entry rendered size. **Estimate**: about -50 KB gzip on the `/` initial closure. On `/login`, zod still loads, so only the Sentry part helps there unless validators are rewritten without zod (estimate). Risk: errors thrown before Sentry init are not captured.

4. **Trim the service worker precache to the app shell.** File: `frontend/vite.config.ts`, `VitePWA.workbox.globPatterns` (line 47) and `globIgnores` (lines 49 to 55). Change: precache `index.html`, entry, CSS, `query-vendor`, `ui-vendor`, icons; leave lazy page chunks to `runtimeCaching` (CacheFirst on first use). Precache falls from 121 entries (2.4 MiB) to about 15 entries (about 0.8 MiB raw). **Estimate**: about 1.6 MiB less background download per install or update. It does not block LCP on the first visit (the SW registers after load), but it competes for a 1.6 Mbps link and re-downloads on every release. Not measured.

5. **Add explicit cache rules for the service worker and manifest.** File: `frontend/public/_headers`. Change: add `/sw-v2.js` and `/manifest.webmanifest` with `Cache-Control: no-cache`. **Estimate**: no first-paint change; prevents a stale SW or manifest after a deploy. Effort: trivial.

Not ranked (noted for later): `excel-vendor` (869 KB raw) and `pglite-vendor` (520 KB raw) are lazy and off the first paint. They matter for the pages that use them (agency exports; local mode). Gzip sizes are upper bounds for Brotli on Cloudflare.

## 8. Limits of this audit

- One build, one device profile (Pixel 5 emulation, Slow 4G, CPU 4x), three runs per route. Real Indian devices (low-end Android, 2G/3G fallback) will be slower.
- Service worker was blocked for the measurement, so first-visit SW install cost is not in the timing (see quick win 4).
- Experiment (section 5) excludes the PWA plugin; the real change must be re-measured with the real config.
- Fonts were measured on the allowlisted CDN, not from a self-hosted copy.
- No accessibility, functional or visual review was part of this audit.

## 9. Verification

- `npm run build` passed (tsc plus vite build; 121 precache entries).
- Baseline medians: `E:/scratch/perf-tools/results.json`. Experiment: `results-exp2.json`.
- The application repo was not modified: no source, config or public file was changed. The only file added is this report.
