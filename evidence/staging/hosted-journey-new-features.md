# Hosted staging journey: new agency features

Date 2026-11-30. Environment: hosted staging (Supabase project ref ydkhgclfjdksicpwqzmw). Run tag 2ZYS94. Owner, admin and staff throwaway users only.

Totals: PASS 16, FAIL 2, SKIP 3.

| Step | Role | Check | Result | Evidence or cause | Likely cause (FAIL) |
|---|---|---|---|---|---|
| n1.00 | owner | sign in as the agency owner through the login form (new features) | PASS | landed on / |  |
| n1.01 | owner | fleet: at least two trucks with different payload_kg (precondition via the fleet RPC if missing) | PASS | 2 distinct payloads shown (16000 kg, 3000 kg); precondition: two payloads already present; an active driver is already employed |  |
| n1.02 | owner | fleet: a truck has an assigned driver (Assign Truck on the drivers page if none) | FAIL | no driver without a truck and no driver with a truck; nothing to assign; page: "Agency Portal smoke-owner@truckopti.test Notifications MENU Home Fleet Drivers Jobs Earnings Team Clients Order import Load plan Consignments Invoices Expenses Fuel logs Tyres Trac" | Roster gap in the app: an active driver employment exists (REST check in n1.01), but the drivers page snapshot (supabase/functions/agency-portal-drivers, action snapshot) lists only drivers already linked to a truck (agency_trucks.driver_id not null). A newly employed driver therefore has no Assign Truck control, and every fleet card reads Unassigned. Likely app defect: the link path for an unlinked driver is missing from the UI. |
| n2.00 | owner | fuel page loads (mileage and recent fills sections) | PASS | heading "Fuel logs"; no error state; mileage and fills sections visible |  |
| n2.01 | owner | fuel: two fills with increasing odometer are saved for one truck | PASS | saved odometers 581512 and 582012 km |  |
| n2.02 | owner | fuel: mileage shows km per litre and fuel cost per km for the truck | PASS | truck fills 4; km per litre 10.00; fuel cost per km ₹10.00 |  |
| n2.03 | owner | fuel: a lower odometer than the last fill is refused with a message | PASS | refused: "The odometer must be higher than the last fill (5,82,012 km)." |  |
| n3.01 | owner | tyres: add a tyre to stock | PASS | serial TJT2ZYS94 in stock |  |
| n3.02 | owner | tyres: fit to a truck position, tyre life shows, then rotate adds km | PASS | fitted at FL: life 0 km after fit, 800 km after rotate |  |
| n3.03 | owner | tyres: fitting an already-fitted tyre again is refused (fit not offered) | PASS | events offered while fitted: rotate, remove, puncture (no fit) |  |
| n3.04 | owner | tyres: remove from truck, then retire the stock tyre (cleanup) | PASS | removed (life 1,000 km kept on record); retired |  |
| n4.01 | owner | jobs: Assign Driver opens; suggested trucks list reasons and exclude an undersized truck | SKIP | no accepted job without a driver and no offer to accept; jobs come from the marketplace shipment flow, which has no agency-side command |  |
| n4.02 | owner | jobs: Escape closes Assign Driver and focus returns to its trigger | SKIP | the Assign Driver dialog did not open in n4.01 |  |
| n5.01 | owner | routes: /routes opens for the agency owner (route optimiser) | FAIL | owner redirected to /agency/dashboard: /routes is gated to roles user and admin (App.tsx CUSTOMER_ROLES); page: "Agency Portal smoke-owner@truckopti.test Notifications MENU Home Fleet Drivers Jobs Earnings Team Clients Order import Load plan Consignments Invoices Expenses Fuel logs Tyres Trac" | App route gate: /routes allows roles user and admin only (frontend/src/App.tsx CUSTOMER_ROLES). The agency owner is redirected. Likely a design gap; the agency menu links elsewhere. |
| n6.01 | owner | expenses: Export for accounting gives a Tally XML and a Busy CSV (balanced) | PASS | tally-vouchers-2026-11-01-to-2026-11-30.xml: well-formed, 9 voucher(s), debits = credits; busy-vouchers-2026-11-01-to-2026-11-30.csv: 18 row(s), debit 22500.00 = credit 22500.00 |  |
| n6.02 | owner | payroll: Export for accounting (only for a closed period) | SKIP | no "Export for accounting" menu on /agency/payroll (it only appears when this list has data) |  |
| n6.03 | owner | invoices: Export for accounting (only if invoices exist) | PASS | tally-vouchers-2026-11-19-to-2026-11-30.xml: well-formed, 9 voucher(s), debits = credits; busy-vouchers-2026-11-19-to-2026-11-30.csv: 36 row(s), debit 106200.00 = credit 106200.00 |  |
| n7.01 | owner | order import: Tally day book XML detected, rows shown, one order imported and listed | PASS | Detected: Tally day book; 2 row(s), 0 with errors; imported and listed as TJ2ZYS94-T; draft cancelled |  |
| n7.02 | owner | order import: SAP delivery list detected, preview rows and errors | PASS | Detected: SAP delivery list; 2 row(s), 0 with errors (not imported) |  |
| n7.03 | owner | order import: Busy sales register detected, preview rows and errors | PASS | Detected: Busy sales register; 2 row(s), 0 with errors (not imported) |  |
| n5.02 | admin | routes (supplemental, platform admin, the role /routes allows): optimise, km saved, estimate label, save | PASS | order Thane > Pune > Vadodara > Ahmedabad; typed 1,850 km, optimised 868 km, saved 982 km; estimate note shown; route saved |  |

Screenshots: evidence/staging/journey/<step>-<role>.png. No secrets, tokens or passwords are recorded.

Staging keeps append-only rows by design: fuel logs and route saves cannot be deleted in the UI; the tyre is removed and retired; the imported draft order is cancelled through the UI where possible.
