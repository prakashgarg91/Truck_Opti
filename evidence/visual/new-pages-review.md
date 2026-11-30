# Visual and interaction review: new agency pages (local harness)

Scope: `/agency/fuel`, `/agency/tyres`, the "Export for accounting" menu on `/agency/expenses` and `/agency/payroll`, and the "Suggested trucks" panel in the Assign Driver modal on `/agency/jobs`.
Build: commit 1fb8127e (scratch clone `E:/scratch/truckopti-visual`), local harness only (embedded PostgreSQL 18.6 with all 82 migrations, Supabase-shaped shim on 127.0.0.1, Vite dev server, headless Chromium with the network closed except the harness host).
Viewports: desktop 1280x900, mobile 390x844. Signed in as the seeded agency owner (`owner@journey.test`, local harness password from `scripts/harness/seed.mjs`). Trial started from `/subscription` first, as the journey does.
No application code was changed. Nothing was pushed. Nothing outside the scratch clone was touched.

## Findings

Severity: **High** = blocks or misleads a keyboard or assistive-tech user, or a core task; **Medium** = clear defect or friction, visible to users; **Low** = copy, polish or to-confirm.

| # | Page | Severity | What | How to reproduce |
|---|------|----------|------|------------------|
| 1 | /agency/jobs (Assign Driver modal) | High | Focus does not move into the dialog when it opens, so it stays on the "Assign Driver" button behind it. Escape does nothing when the dialog was opened by mouse (2 of 2 attempts; the dialog stayed open). When opened from the keyboard, Tab moves focus out of the dialog into the page behind it (it reached the sidebar "Home" link). Keyboard Escape was not recorded in the final run. Keyboard users can't close it and can't stay inside it. | Sign in as the owner with an accepted job and an assignable truck. Focus "Assign Driver", press Enter. Open by mouse, press Escape: dialog remains. Open with Enter on the focused button, press Tab repeatedly: focus leaves the dialog. Evidence: `desk-jobs-modal-mouse-open.png`, `run-observations.txt` (modal-escape, modal-tab-order). Re-check after the fix. |
| 2 | /agency/tyres at 390 px | Medium | With one or more tyres, the table is not wrapped: the whole page scrolls sideways (document width 446 px on a 390 px viewport). The Retire button is pushed off screen. | Mobile 390x844, add one tyre, load `/agency/tyres`. `document.documentElement.scrollWidth` = 446. Evidence: `mob-tyres-data.png`. |
| 3 | /agency/fuel at 390 px | Medium | "Recent fills" table is clipped at the card edge: the Total column reads "₹4,5…" with no visible scroll cue. Money value is cut off. | Mobile 390x844 with three or more fills. Evidence: `mob-fuel-data.png`. |
| 4 | /agency/fuel | Medium | After a successful save the Truck selection resets to "Choose a truck". Other fields keep their values. The owner has to pick the truck again for every fill. Validation stops a save without a truck, so no bad data is written. | Select a truck, fill in the form, click Save fill. The select reads "Choose a truck" afterwards (driver read the value: `truckAfterSave: ""`). Evidence: `run-observations.txt` (fill-saved-feedback, `truckAfterSave: ""`). |
| 5 | /agency/fuel and /agency/tyres | Medium | When the access check cannot reach the server, the page shows "Permission denied. You are signed in, but your current role does not have access to this area. Allowed roles: agency." A network failure reads as a role problem and there is no retry. | Sign in, then block or abort all `/rest/v1/*` requests in the browser. Load `/agency/fuel` or `/agency/tyres`. Evidence: `desk-fuel-error.png`, `desk-tyres-error.png`. Likely the shared route guard, so it probably affects other agency pages too (not checked). |
| 6 | Agency layout (shared, seen on all new pages) | Medium | Light grey text fails WCAG AA contrast (2.56:1, needs 4.5:1). Affected: the sidebar "MENU" label and the signed-in email (12 px, slate-400 on white), and the mobile bottom-nav labels (10 px, slate-400). Computed colours confirmed with `getComputedStyle` (`run-observations.txt`, contrast-debug). The check is approximate: axe-core is not in the repo, so this is a custom pass. | Desktop 1280x900 on any agency page, inspect "MENU" and the email. Mobile 390x844: inspect the bottom nav labels. |
| 7 | /agency/expenses vs /agency/fuel | Medium | Two places to record fuel. `/agency/expenses` has a "Fuel" tab with its own `fuel-form`, and `/agency/fuel` ("Fuel logs") is the new page. Nothing on either page says which one is current, so the same fill can be entered twice. Not checked whether both write to the same table. | Open `/agency/expenses`, click the "Fuel" tab, compare with `/agency/fuel`. Product decision needed: keep one, or link them. |
| 8 | /agency/fuel | Low | Mileage table column "Excluded segments" is not explained anywhere on the page. | Add three fills, read the "Mileage by truck" table. |
| 9 | /agency/payroll | Low | "Export for accounting" appears only after the period is closed. An open period shows no export control and no reason for its absence. Closing needs the last day to have passed (the copy says so). | Open a period, record an adjustment, look for the export control (absent). Evidence: `desk-payroll-period.png`. |
| 10 | /agency/payroll (Tally and Busy files) | Low, to confirm | A period whose only entry is an advance creates a Journal voucher debiting "Driver shortfall receivable" and crediting "Driver advances" for 2,000.00. The narration reads "Driver pay 2026-10-01 to 2026-10-31: Journey Driver". Net pay is negative, so "Driver pay" is misleading. Tally voucher numbers are internal IDs (`payroll-…-<uuid>`, `expense-<uuid>`). The finance owner should confirm the ledger mapping and the re-import behaviour before the file is used with real books. | Close a period with one advance, open the export menu, download the Tally file. Samples: `downloads/payroll-tally.xml`, `downloads/payroll-busy.csv`. |
| 11 | /agency/jobs | Low | Two identical "Failed to load jobs" toasts appear. Seen with the local shim, which answers the `agency-portal-jobs` edge function with 501. Probably a double fetch in dev (StrictMode) and probably not in production. Verify in a production build. | Load `/agency/jobs` with the edge function failing. Evidence: `desk-empty-jobs.png` (two toasts). |
| 12 | /agency/fuel, /agency/expenses | Low | The trial banner's text sits under the success/error toasts at 1280 px (toasts cover "Pick a plan to keep going"). | Save a fill, read the top of the page. Evidence: `desk-fuel-odometer-rule.png`. |

## What was checked and passed

- **Empty states** (desktop and mobile, all five pages): fuel "Mileage appears after a truck has two fills" and "No fuel logs yet. Add the first fill above."; tyres "No tyres recorded yet. Add the first tyre below."; expenses export disabled with "No expenses in this period to export."; jobs "No customer authorizations yet…". Copy reads plainly. Screenshots `*-empty-*.png`.
- **Loading state**: the fuel page shows a skeleton of the agency layout while the access check runs (REST delayed 6 s). Screenshot `desk-fuel-loading.png`.
- **Validation**: empty fuel submit lists six field errors ("Choose a truck.", "Enter litres between 1 and 1,000.", …). The odometer rule shows "The odometer must be higher than the last fill (1,01,000 km)." inline and as a toast, with Indian digit grouping.
- **Success and maths**: three fills of 50 L at 100,000 / 100,500 / 101,000 km show 10.00 km/L and ₹9.00 per km (₹4,500 / 500 km). Correct. Tyre fitted at 100,000 km and removed at 100,800 km shows Life 800 km. Correct.
- **Tyre status**: "In stock" → "Fitted" with truck and position → "In stock, Not on a truck" after removal.
- **Expenses export**: Tally Prime XML is disabled until a company name is typed, and the helper text says why. Busy CSV and Generic CSV are enabled.
- **Keyboard, expenses export menu**: Enter opens it (`aria-expanded=true`), focus moves to the company-name input on Tab, Escape closes it (`aria-expanded=false`) and returns focus to "Export for accounting".
- **Keyboard, fuel and tyre forms**: Tab order follows the visual order (Truck → Date → Litres → Price → Total → Odometer, and Tyre → Truck → Position → Odometer → Date). Date fields take extra Tab stops for their day/month/year parts, which is normal browser behaviour.
- **Suggested trucks copy**: "No single truck can carry 8,000 kg. The eligible fleet covers 6,000 kg, short by 2,000 kg." then "2 not suggested" and "All trucks". Clear and honest about why nothing is suggested. Layout fits at 390 px.
- **Page-level overflow, no problem**: fuel, expenses export and jobs modal all keep the page at 390 px wide (the fuel table is clipped inside its card, see finding 3; the jobs status chips sit in their own scroll row). Only tyres overflows the page (finding 2).
- **Console**: no uncaught page errors (`pageerror`) on any page. Console errors listed in `run-observations.txt` (`console-errors`) come from the harness: the 501 for `agency-portal-jobs` (not implemented in the shim) and the deliberate REST aborts. No app JS errors.

## Downloads (Export for accounting)

All six files were saved by the browser and are in `evidence/visual/downloads/`:

| Page | Format | Suggested name | Size | Check |
|------|--------|----------------|------|-------|
| expenses | Tally Prime XML | tally-vouchers-2026-11-01-to-2026-11-30.xml | 1,051 B | well-formed XML (python `xml.dom.minidom`), root ENVELOPE, company name present |
| expenses | Busy CSV | busy-vouchers-2026-11-01-to-2026-11-30.csv | 355 B | 3 rows (header + 2), 7 columns, debits equal credits |
| expenses | Generic ledger CSV | ledger-2026-11-01-to-2026-11-30.csv | 349 B | 3 rows, 7 columns |
| payroll | Tally Prime XML | tally-vouchers-2026-10-01-to-2026-10-31.xml | 1,101 B | well-formed XML, ENVELOPE root |
| payroll | Busy CSV | busy-vouchers-2026-10-01-to-2026-10-31.csv | 429 B | 3 rows, 7 columns |
| payroll | Generic ledger CSV | ledger-2026-10-01-to-2026-10-31.csv | 423 B | 3 rows, 7 columns |

Checks were run with `python -I` on the downloaded copies.

## States, keyboard and layout by page

| Page | Desktop 1280x900 | Mobile 390x844 |
|------|------------------|----------------|
| /agency/fuel | empty, validation, success (3 fills), odometer rule, loading, error (permission-denied) | empty, data (overflow in table: finding 3) |
| /agency/tyres | empty, add tyre, fit, remove, error (permission-denied) | empty, data (page overflow: finding 2) |
| /agency/expenses | empty (export disabled), add expense, export menu open/close by keyboard, 3 downloads | empty, export menu open |
| /agency/payroll | empty, open period, advance recorded, close, 3 downloads | empty |
| /agency/jobs | empty, Assign modal (mouse and keyboard), Escape (fails, finding 1) | Assign modal |

## Method and limits

- Stack: a scratch copy of `scripts/harness/run.mjs` in `E:/scratch/truckopti-visual/.visual-review/` (not committed, excluded in `.git/info/exclude`). It starts the embedded PostgreSQL with all migrations (`D:/tmp/pgrace`), the seed, the shim and Vite with the harness environment, then runs Playwright with the network closed except the harness host. The real `.env.local` is never read.
- Jobs and Assign modal: the local shim answers the `agency-portal-jobs` edge function with 501, so the jobs list and driver list were served by a response mocked in the browser (one 8,000 kg job, two 3-tonne trucks). The modal and "Suggested trucks" panel are the real components; the data is not. Finding 1 needs re-checking with real data.
- Payroll data: an October 2026 period opened, one 2,000 advance recorded, the period closed. Expenses: one 1,250.50 toll on truck MH04JRNY0901.
- Loading and error states were forced by delaying (6 s) or aborting all REST calls in the browser.
- Not done: screen-reader testing (NVDA/VoiceOver), real-device touch testing, colour-blind simulation, headed-browser review, production build. Contrast was measured by script on computed styles, not with axe.
- Screenshots are full-page captures. The sidebar in them ends at the viewport height, which is a capture artefact of the sticky sidebar, not a defect.
- The Vite dev server on port 5197 belonging to the user's own checkout (`D:\Github\Truck_Opti`) was left running and not used. Ports 5197 and 5198 and all staging, pilot and production URLs were not used.

## Evidence files

- Screenshots: `evidence/visual/*.png` (28 files; `.gitignore` excludes `*.png`, so they were force-added).
- Download samples: `evidence/visual/downloads/`.
- Observation log: `evidence/visual/run-observations.txt` (one line per observation, copied from the final run).
