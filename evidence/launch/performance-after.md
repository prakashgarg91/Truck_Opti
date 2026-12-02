# Performance after: quick wins 1 and 5

Date: 2026-12-02. Scope: `frontend/vite.config.ts` manualChunks and `frontend/public/_headers`.
Baseline: `evidence/launch/performance-audit.md` (commit `bc7e9522`). Re-measured here on the same
machine, same profile, so the before numbers below are fresh, not copied from the audit.

## Changes applied

1. `frontend/vite.config.ts`: replaced the object-form `manualChunks` with a function. Groups kept:
   `react-vendor` (react, react-dom, scheduler, react-router), `supabase-vendor` (@supabase/*),
   `query-vendor` (@tanstack/*), `ui-vendor` (lucide-react, react-hot-toast). Removed the forced
   groups for three, map (leaflet), pdf (jspdf, html2canvas), excel (xlsx-js-style, papaparse) and
   pglite, so Rollup places them with the lazy routes that import them.
   React DOM is in `react-vendor` only (checked: no three, pdf or other heavy chunk contains it).
2. `frontend/public/_headers`: added `Cache-Control: no-cache` for `/sw-v2.js` and
   `/manifest.webmanifest`. Existing rules are unchanged; `/assets/*` stays immutable.

## Initial transfer (`/` and `/login` share the same entry closure)

Closure = index.html + entry chunk + static imports + modulepreload links + CSS (gzip level 9).

| Part | Before (B) | After (B) |
|---|---|---|
| index.html | 1,153 | 1,158 |
| entry JS | 159,282 | 103,858 |
| modulepreload + static closure JS | 492,840 (three 289,708; pdf 173,839; react/ui/query included) | 131,136 (react-vendor 61,509; supabase-vendor 44,057; ui 15,175; query 10,395) |
| CSS | 24,703 | 24,703 |
| **Initial transfer, gzip** | **677,131 B (661.3 KiB)** | **260,855 B (254.7 KiB)** |

Change: -416,276 B (-61.5%). Raw JS closure: 2,274,910 B to 794,873 B.

## Browser measurement (Slow 4G, CPU 4x, Pixel 5 profile, median of 3)

Same script as the audit (`E:/scratch/perf-tools/measure.mjs`), service worker blocked, fresh context per run.

| Route | Metric | Before | After |
|---|---|---|---|
| `/` | LCP | 5,916 ms | **2,256 ms** |
| `/` | FCP | 5,916 ms | 2,256 ms |
| `/` | Transfer | 722.8 KiB | 314.8 KiB |
| `/` | Requests | 11 | 11 |
| `/` | Long tasks (count / total ms) | 5 / 1,925 | 3 / 348 |
| `/login` | LCP | 4,180 ms | **2,168 ms** |
| `/login` | FCP | 4,124 ms | 2,092 ms |
| `/login` | Transfer | 718.1 KiB | 310.1 KiB |
| `/login` | Requests | 12 | 12 |
| `/login` | Long tasks (count / total ms) | 4 / 445 | 3 / 406 |

Raw results: `E:/scratch/perffix-results-before.json`, `E:/scratch/perffix-results-after.json`.

## Lazy route smoke (preview on 127.0.0.1:4173, console open)

Results: `E:/scratch/perffix-smoke-after.json`.

| Route | Status | Chunk errors | Uncaught errors |
|---|---|---|---|
| `/` | 200, content rendered | 0 | 0 |
| `/login` | 200, content rendered | 0 | 0 |
| `/pricing` | 200, content rendered | 0 | 0 |
| `/terms` | 200, content rendered | 0 | 0 |
| `/contact` | 200, content rendered | 0 | 0 |
| `/driver/register` | 200, content rendered | 0 | 0 |
| `/agency/register` | 200, content rendered | 0 | 0 |
| `/packing`, `/routes` | 200, redirected to `/login` (protected) | 0 | 0 |

The only console errors were `net::ERR_FAILED` for requests the harness blocks on purpose (off-box
hosts such as the `example.invalid` Supabase URL). Every JS and CSS file in `dist/assets` (119 files)
returns 200 from the preview server.

Not verified in the browser: the lazy pages behind auth (packing 3D viewer, invoice PDF, agency
exports, map view). They need a signed-in session against a hosted backend, which this scratch
check does not use. Their chunks are emitted and served, but their runtime behaviour is untested.

## Build and gates

- `npm run build` (dummy `VITE_SUPABASE_URL=https://example.invalid`, `VITE_SUPABASE_ANON_KEY=dummy`): passes.
  Chunk-size warning is the same kind as before (`Some chunks are larger than 500 kB`); the chunks
  it names are TruckViewer (874 KiB), xlsx (850 KiB) and pglite (520 KiB), all lazy. The three
  before-chunks over 500 kB (three-vendor, excel-vendor, pdf-vendor) are gone from the entry path.
- `npx tsc --noEmit -p .`: exit 0.
- `npx vitest run` (full): 182 test files passed, 3672 tests passed.

## Open issue found during this work (not changed here)

**Service worker precache grew: 121 entries (2,416 KiB) before, 127 entries (5,537 KiB) after.**
`frontend/vite.config.ts` `workbox.globIgnores` still names `three-vendor`, `excel-vendor`,
`pdf-vendor`, `map-vendor` and `pglite-vendor`. Those files no longer exist under those names, so
the ignores match nothing and the large lazy chunks (TruckViewer, xlsx, jspdf, pglite, map) are now
precached on install. This is outside the two requested changes, so it was left as is. The fix is
audit quick win 4 (precache only the app shell and use runtime caching for lazy chunks), and the
`runtimeCaching` regex for vendor chunks needs the same renaming. Recommended as a follow-up.

## Rollback

Revert `frontend/vite.config.ts` manualChunks to the object form and remove the two `_headers`
blocks. No data or schema changes.
