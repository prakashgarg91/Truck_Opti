# Hosted staging journey: new agency features (run 2)

Date 2026-11-30. Environment: hosted staging (Supabase project ref ydkhgclfjdksicpwqzmw). Owner, admin and staff throwaway users only. Full run tag 30VLG6; steps n1.00, n4.01, n4.02 and n6.02 re-run in a second pass (targeted, same script) and merged here.

Totals: PASS 19, FAIL 2, SKIP 0.

| Step | Role | Check | Result | Evidence or cause | Likely cause (FAIL) |
|---|---|---|---|---|---|
| n1.00 | owner | sign in as the agency owner through the login form (new features) | PASS | landed on / |  |
| n1.01 | owner | fleet: at least two trucks with different payload_kg (precondition via the fleet RPC if missing) | PASS | 2 distinct payloads shown (16000 kg, 3000 kg); precondition: two payloads already present; an active driver is already employed |  |
| n1.02 | owner | fleet: a truck has an assigned driver (Assign Truck on the drivers page if none) | PASS | 4 truck(s) already show "Driver: assigned" |  |
| n2.00 | owner | fuel page loads (mileage and recent fills sections) | PASS | heading "Fuel logs"; no error state; mileage and fills sections visible |  |
| n2.01 | owner | fuel: two fills with increasing odometer are saved for one truck | PASS | saved odometers 583012 and 583512 km |  |
| n2.02 | owner | fuel: mileage shows km per litre and fuel cost per km for the truck | PASS | truck fills 6; km per litre 10.00; fuel cost per km ₹10.00 |  |
| n2.03 | owner | fuel: a lower odometer than the last fill is refused with a message | PASS | refused: "The odometer must be higher than the last fill (5,83,512 km)." |  |
| n3.01 | owner | tyres: add a tyre to stock | PASS | serial TJT30QARI in stock |  |
| n3.02 | owner | tyres: fit to a truck position, tyre life shows, then rotate adds km | PASS | fitted at FL: life 0 km after fit, 800 km after rotate |  |
| n3.03 | owner | tyres: fitting an already-fitted tyre again is refused (fit not offered) | PASS | events offered while fitted: rotate, remove, puncture (no fit) |  |
| n3.04 | owner | tyres: remove from truck, then retire the stock tyre (cleanup) | PASS | removed (life 1,000 km kept on record); retired |  |
| n4.01 | owner | jobs: Assign Driver opens; Suggested trucks ranks the fitting truck first and lists the undersized, reserved and expired trucks as not suggested with reasons | PASS | ranked first: MH12SM20873 (4 reason line(s)); excluded with reasons: undersized MH12TJ2ZPN4QB; reserved window MH12SM29991; expired insurance MH12SM42086 |  |
| n4.02 | owner | jobs: Tab stays inside Assign Driver while open; Escape closes it and focus returns to its trigger | PASS | Tab x12 stayed inside the dialog; Escape closed it; focus on the trigger |  |
| n5.01 | owner | routes: /routes opens for the agency owner (route optimiser) | FAIL | locator.waitFor: Timeout 30000ms exceeded.; page: "Notifications 0 unread Mark all read Clear all No notifications yet TruckOpti v2.0.0 S smoke-owner smoke-owner@truckopti.test ✓ Growth Plan Notifications MENU Home Sale orders Pack" | Not re-run in this pass. The /routes gate now includes the agency role (frontend/src/App.tsx line 169), yet the owner session timed out on the route page locator and showed the customer menu (Sale orders). Likely an app defect in the agency route render path; needs a targeted re-run after the fix. |
| n6.01 | owner | expenses: Export for accounting gives a Tally XML and a Busy CSV (balanced) | PASS | tally-vouchers-2026-11-01-to-2026-11-30.xml: well-formed, 9 voucher(s), debits = credits; busy-vouchers-2026-11-01-to-2026-11-30.csv: 18 row(s), debit 22500.00 = credit 22500.00 |  |
| n6.02 | owner | payroll: open 2026-11-16 to 2026-11-29, record a driver advance, close the period, then Export for accounting | FAIL | period closed (server) but no "Export for accounting" menu in the open session; after a reload the menu is present; page: "Agency Portal smoke-owner@truckopti.test Notifications MENU Home Fleet Drivers Jobs Earnings Team Clients Order import Load plan Consignments Invoices Expenses Fuel logs Tyres Trac" | Stale page state after close: the server closes the period and writes 4 lines (verified in staging), but the open session keeps the period chip at Open and never renders the Export for accounting menu; a reload shows it. Likely app defect: the payroll page does not refresh the selected period after close_period (frontend/src/pages/AgencyPayrollPage.tsx handleClose). Not a data fault. |
| n6.03 | owner | invoices: Export for accounting (only if invoices exist) | PASS | tally-vouchers-2026-11-19-to-2026-11-30.xml: well-formed, 9 voucher(s), debits = credits; busy-vouchers-2026-11-19-to-2026-11-30.csv: 36 row(s), debit 106200.00 = credit 106200.00 |  |
| n7.01 | owner | order import: Tally day book XML detected, rows shown, one order imported and listed | PASS | Detected: Tally day book; 2 row(s), 0 with errors; imported and listed as TJ30QARI-T; draft cancelled |  |
| n7.02 | owner | order import: SAP delivery list detected, preview rows and errors | PASS | Detected: SAP delivery list; 2 row(s), 0 with errors (not imported) |  |
| n7.03 | owner | order import: Busy sales register detected, preview rows and errors | PASS | Detected: Busy sales register; 2 row(s), 0 with errors (not imported) |  |
| n5.02 | admin | routes (supplemental, platform admin, the role /routes allows): optimise, km saved, estimate label, save | PASS | order Thane > Pune > Vadodara > Ahmedabad; typed 1,850 km, optimised 868 km, saved 982 km; estimate note shown; route saved |  |

Screenshots: evidence/staging/journey/<step>-<role>.png. No secrets, tokens or passwords are recorded.

Staging rows created by the seed (scripts/staging/seed_job_for_assign.mjs): accepted job a5e10000-...-000000000001 (SMOKE-ASSIGN-TARGET, 5000 kg, no driver); blocking job a5e10000-...-000000000002 (SMOKE-ASSIGN-BLOCK) with an active reservation on MH12SM29991; drivers Smoke Driver Small Truck, Smoke Driver Reserved, Smoke Driver Expired (no login); employment rows; trucks MH12TJ2ZPN4QB, MH12SM29991, MH12SM42086 linked to those drivers; MH12SM20873 linked to Smoke Driver.

Payroll: periods 2026-11-01 to 2026-11-15 (closed, advance 500 INR) and 2026-11-16 to 2026-11-29 (run 2) were opened and closed through the UI; closed periods cannot be reopened or deleted.

Staging keeps append-only rows by design: fuel logs, route saves and payroll periods cannot be deleted in the UI.
