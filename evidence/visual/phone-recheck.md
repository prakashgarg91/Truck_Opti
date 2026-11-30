# Phone recheck at 390x844 (local harness only)

Scope: `/agency/fuel`, `/agency/tyres`, and the `/agency/jobs` Assign Driver dialog (Escape and Tab).
Environment: local harness only. Embedded PostgreSQL with all 83 migrations, the journey seed, the local
Supabase shim on 127.0.0.1, the Vite dev server, and headless Chromium at viewport 390x844 (no touch emulation).
Sign-in as the seeded owner (`owner@journey.test`, harness password). Nothing hosted was contacted. The
owner started the 14-day trial through the UI, then one fuel fill and one tyre were added through the UI.
Screenshots: `evidence/visual/phone-recheck/`. Raw measurements: `evidence/visual/phone-recheck-measurements.json`.

## Results

| # | Check | Measured | Result |
|---|-------|----------|--------|
| 0 | Sign in and start trial via UI | landed on /agency/dashboard; trial started | PASS |
| F1 | Add one fuel fill via UI | "Phone Check Pump" row visible in Recent fills | PASS |
| T1 | Add one tyre via UI | "PC-TYRE-001" row visible in All tyres | PASS |
| F2 | /agency/fuel: no sideways page scroll | documentElement.scrollWidth 390 = innerWidth 390 | PASS |
| F3 | /agency/fuel: Recent fills Total column | Total cell (₹9,000.00) right edge 541px, region right edge 357px. Not visible without scrolling, but the region scrolls (scrollWidth 630 > clientWidth 324) and the cell is fully reachable inside the region (right edge 357px after region scroll) | PASS (reachable in its own region) |
| F4 | /agency/fuel: tab order | 30 stops: Km-per-litre region, truck select, date, litres, price, total, odometer, station, payment mode, receipt ref, Save fill, Recent fills region, then nav. No stop is off-screen horizontally | PASS |
| T2 | /agency/tyres: no sideways page scroll | BEFORE fix: documentElement.scrollWidth 446 vs innerWidth 390 (FAIL). AFTER fix: 390 = 390 | PASS after fix |
| T3 | /agency/tyres: table region | region clientWidth 324, scrollWidth 485, so the table scrolls inside its own region | PASS |
| T4 | /agency/tyres: tab order | 30 stops, none off-screen horizontally | PASS |
| J1 | /agency/jobs: Assign Driver dialog, focus in, Tab trapped, Escape closes | Not run. The harness has no accepted job, and the jobs list comes from `/functions/v1/agency-portal-jobs`, which the shim answers 501 (hosted-only). The jobs page itself measured 390 = 390 with no rows | SKIP (needs hosted data or a local job fixture) |

## Root cause and fix (T2)

- Element: `span.sr-only` with text "Actions", the screen-reader-only header of the Actions column in the tyre
  table (`frontend/src/pages/AgencyTyresPage.tsx`, `<th>` near line 308). It is `position: absolute`, at left 445px
  and right 446px.
- Its nearest positioned ancestor is the document. The scroll wrapper `div[role=region].w-full.max-w-full.overflow-x-auto`
  is `position: static`, so the absolute box is not clipped by the wrapper and widens the whole page to 446px.
- Fix: add `relative` to that region wrapper (`className="relative w-full max-w-full overflow-x-auto"`). The
  absolute header is now positioned and clipped inside the scroll region.
- Test: `frontend/src/pages/AgencyTyresPage.test.ts`, the existing region test now also asserts `relative` on the region.

## Gates

- `npx vitest run src/pages src/layouts`: 66 files, 1226 tests passed.
- `npx tsc --noEmit -p .`: exit 0.
- `npx eslint src/pages/AgencyTyresPage.tsx src/pages/AgencyTyresPage.test.ts --max-warnings 0`: exit 0.

## Open

- J1 (Assign Driver Escape and Tab) is not verified at runtime. The code path (`onAssignDialogKeyDown`,
  focus return) exists in `frontend/src/pages/AgencyJobsPage.tsx` around lines 318-354. It needs an accepted job
  in the local harness, or a hosted test environment.
- Screenshots were captured and measured, but not visually reviewed by eye at 390px.
