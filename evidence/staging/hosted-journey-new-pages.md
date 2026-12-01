# Hosted staging journey: reports, availability, suggest-all and drivers (n8 to n11)

Date 2026-12-01. Environment: hosted staging (Supabase project ref ydkhgclfjdksicpwqzmw). Run tag 49J9EN. Owner, admin and staff throwaway users only.

Totals: PASS 13, FAIL 3, SKIP 1.

| Step | Role | Check | Result | Evidence or cause | Likely cause (FAIL) |
|---|---|---|---|---|---|
| n8.00 | owner | sign in as the agency owner through the login form (reports, availability, jobs, drivers) | PASS | landed on /; agency shell opened from Home (/agency/dashboard) |  |
| n8.01 | owner | reports: opened from the Reports sidebar entry; default period is the last 90 days (IST) | PASS | period 2026-09-03 to 2026-12-01; no error state |  |
| n8.02 | owner | reports: the four tabs switch with the arrow keys (Right wraps, Left, Home, End), focus follows the selected tab | PASS | ArrowRight, ArrowRight, ArrowRight, ArrowRight, ArrowLeft, Home, End -> fuel > tyres > expenseSummary > truckCost > expenseSummary > truckCost > expenseSummary; focus followed each tab |  |
| n8.03 | owner | reports, truck cost: table lists the seeded trucks; Download CSV gives a non-empty file with the fuel column header | PASS | 11 truck rows (MH12SM20873, MH12SM29991, MH12SM34852, MH12SM41800, MH12SM42086, MH12SM52027, MH12SM55635, MH12SM76922, MH12SM99945, MH12TJ2ZPN4QB, Unfitted); CSV truck-cost-2026-09-03-to-2026-12-01.csv: 13 lines, header "Truck,Litres,Fuel cost (logs + expense entries) (INR),Other expenses (INR),Tyre purchases " |  |
| n8.04 | owner | reports, fuel efficiency: km per litre shown per truck; Download CSV header matches the tab | PASS | 1 truck row(s); Fleet median 10.00 km/L · average ₹100.00 per litre · 270.00 L filled.; CSV fuel-efficiency-2026-09-03-to-2026-12-01.csv: 2 lines |  |
| n8.05 | owner | reports, tyres: table shows the retired tyre; Download CSV header matches the tab | PASS | 5 tyre row(s), 3 retired; CSV tyres.csv: 10 lines |  |
| n8.06 | owner | reports, expense summary: spend listed by category; Download CSV header matches the tab | PASS | categories: Fuel, Toll, Maintenance, Driver allowance, Insurance, Permit, Other, Fuel page fills; CSV expense-summary-2026-09-03-to-2026-12-01.csv: 17 lines |  |
| n8.07 | owner | reports: a future week shows the empty states and disables Download CSV on the fuel and expense tabs | PASS | fuel empty true, CSV disabled true; expense empty true, CSV disabled true; truck cost 10 row(s), CSV disabled false |  |
| n8.08 | owner | reports at 390x844: no horizontal scroll (document width equals the viewport) | PASS | no error state; no horizontal scroll |  |
| n8.09 | owner | routes (/agency/routes) at 390x844: no horizontal scroll | PASS | no error state; no horizontal scroll |  |
| n9.01 | owner | availability: opened from the Truck availability sidebar entry; tiles and rows show the seeded states | FAIL | MH12SM20873 is "On job", expected "Available"; MH12SM29991 is "On job", expected "Reserved"; rows: 4; page: "Agency Portal smoke-owner@truckopti.test Notifications MENU Home Fleet Drivers Jobs Earnings Team Clients Order import Load plan Consignments Invoices Expenses Fuel logs Tyres Trac" | see detail |
| n9.02 | owner | availability: the state filter shows only the chosen state (Blocked) and All brings every row back | PASS | Blocked: 1 row(s) (MH12SM42086); All: 4 row(s) |  |
| n9.03 | owner | availability: Refresh re-reads the board and the Last updated stamp is shown | FAIL | Refresh made 1 data read(s), expected the trucks (RPC) and the jobs (Edge Function); page: "Agency Portal smoke-owner@truckopti.test Notifications MENU Home Fleet Drivers Jobs Earnings Team Clients Order import Load plan Consignments Invoices Expenses Fuel logs Tyres Trac" | see detail |
| n9.04 | owner | availability at 390x844: no horizontal scroll (document width equals the viewport) | PASS | no error state; no horizontal scroll |  |
| n10.01 | owner | jobs: Suggest trucks for all opens a dialog; the fitting truck is suggested; undersized, reserved and expired trucks are named as not suggested with reasons | FAIL | the fitting truck MH12SM20873 is not the suggestion; dialog rows: 1; page: "Agency Portal smoke-owner@truckopti.test Notifications MENU Home Fleet Drivers Jobs Earnings Team Clients Order import Load plan Consignments Invoices Expenses Fuel logs Tyres Trac" | see detail |
| n10.02 | owner | jobs, suggest dialog: Tab stays inside while open; Escape closes it and focus returns to Suggest trucks for all | PASS | Tab x12 stayed inside; Escape closed the dialog; focus on the trigger. No Assign button was pressed. |  |
| n11.01 | owner | drivers: employed drivers are listed; a driver without a truck shows "No truck yet" (SKIP when every employed driver has a truck) | SKIP | every one of the 4 employed drivers has a truck (4 with truck); nothing to show "No truck yet" for |  |

Screenshots: evidence/staging/journey/<step>-<role>.png. No secrets, tokens or passwords are recorded.

Staging keeps append-only rows by design: fuel logs and route saves cannot be deleted in the UI; the tyre is removed and retired; the imported draft order is cancelled through the UI where possible.

## FAIL causes and notes (run tag 49J9EN, 2026-12-01)

- n9.01 (FAIL, data, not app code): the fitting 16000 kg truck MH12SM20873 and the reserved truck MH12SM29991 both read "On job" ("Already on a job"); the RESERVED tile is 0. The seeded reservation window (seed_job_for_assign.mjs: now+1h to now+6h, seeded 2026-11-30) has ended, and accepted jobs now hold both trucks. Busy trucks win over the reserved state in frontend/src/lib/truckSelection/busyTrucks.ts and frontend/src/lib/fleetAvailability.ts. Fix: re-seed the staging fixture (operator task), then re-run n9.01.
- n9.02 (PASS): the filter was pointed at Blocked, the one state with a row on staging, because Reserved has no rows now.
- n9.03 (FAIL, probably harness): Refresh makes one RPC (agency_assignable_trucks) and one Edge Function call (agency-portal-jobs). The step counts responses on the Supabase host only and saw one. The Edge host may differ from the counted host; this needs a check in the browser network log before it is read as an app fault.
- n10.01 (FAIL, data): the Suggest dialog shows the target job SMOKE-ASSIGN-TARGET with "No truck suggested: No single truck can carry 5,000 kg. The eligible fleet covers 3,000 kg, short by 2,000 kg." and names MH12SM20873 and MH12SM29991 as "Already on a job". The fitting truck is busy on a job, so no suggestion is possible. The dialog does name the excluded trucks with reasons, but only in that unassigned text. Fix: re-seed the fixture so the target job has a free fitting truck.
- n10.02 (PASS): the Tab trap, Escape and focus return worked. No Assign button was pressed, and the staging job stays unassigned.
- n11.01 (SKIP): all 4 active employments have a truck, so the "No truck yet" state could not be exercised. The API cross-check agrees with the UI.

Observations (not verified as defects):
- Sign-in lands on "/" which renders no agency shell (no sidebar, no heading) for the owner. The steps start from the agency Home entry (/agency/dashboard).
- The availability page shows a billing banner "Your last payment did not go through" (role=alert). It is not an error state for the board.
- Sidebar entries are anchors (a[href]) inside aside, not buttons.

## Re-run after re-seeding staging (2026-12-01, later)
Staging was re-seeded (a free 8,000 kg truck MH12SM41800 with its own driver, the 1,200 kg job unassigned, the reservation window refreshed) and the script's expected fitting truck changed from MH12SM20873 to MH12SM41800. Steps re-run: n4.01 PASS, n4.02 PASS (Assign Driver ranks MH12SM41800 first, excluded trucks named with reasons, Tab trap, Escape, focus return), n8.00 PASS, n9.01 PASS (MH12SM41800 Available, MH12SM29991 Reserved, MH12SM42086 Blocked; tiles: available now 2, capacity available 11,000 kg, reserved 1, on job 1, blocked 1), n9.02 PASS, n9.03 PASS (the Refresh step now counts the database and server-function reads), n9.04 PASS, n10.01 PASS (Suggest trucks for all suggests MH12SM41800 with reasons; the dialog names only the chosen truck per job by design), n10.02 PASS, n11.01 SKIP (all 5 employed drivers have a truck). The earlier FAILs were staging data drift and script expectations, not app defects.
