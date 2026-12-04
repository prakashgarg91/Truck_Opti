# New screens journey (staging, real browser)

Started 2026-12-04T06:37:49.800Z, finished 2026-12-04T06:39:36.712Z. Staging project ref `ydkhgclfjdksicpwqzmw`. Origin `http://localhost:5311`.

## Method

- Viewports: mobile 390x844, desktop 1280x900.
- Roles: owner (agency), staff, driver, admin. Signed in through the real login form each viewport.
- A route PASSes with no error banner, no "Something went wrong", no denial text (except the expected denied state for staff on finance pages), no uncaught page error, no console error and no Supabase HTTP 5xx or unexpected 4xx.
- Staff 4xx answers are recorded as notes, not failures (the staff scope is not known in advance).
- Vite HMR messages and "Failed to load resource" lines are recorded as browser notes; the Supabase HTTP log decides failures.
- Read-only: no download is clicked, no form is saved. The quote lookup is a read-only RPC.
- Not covered: CUSTOMER role, driver consent dialog, Tally/Busy file downloads.

## Summary

PASS 47, FAIL 0, DATA-GAP 0.

## Results

| Role | Viewport | Route | Result | Detail | Screenshot |
| --- | --- | --- | --- | --- | --- |
| owner | mobile | `/agency/quote` | PASS | lookup 411001 to 400001 ran; serviceability: "Serviceable by an active lane for Tata Ace (750 kg) on Smoke Client 79928, valid from 2026-12-03." | `evidence/launch/screens/new/owner-mobile-agency-quote.png` |
| owner | mobile | `/agency/tally-export` | PASS | XML disabled, CSV enabled, company-name hint shown (not clicked) | `evidence/launch/screens/new/owner-mobile-agency-tally-export.png` |
| owner | mobile | `/agency/payables` | PASS | 3 tabs (Vendors and bills / Payments / Driver advances); each opens without an error | `evidence/launch/screens/new/owner-mobile-agency-payables.png` |
| owner | mobile | `/agency/profitability` | PASS | period picker and table shown | `evidence/launch/screens/new/owner-mobile-agency-profitability.png` |
| owner | mobile | `/agency/collections` | PASS | range and totals visible; deposit list present: no rows to show | `evidence/launch/screens/new/owner-mobile-agency-collections.png` |
| owner | mobile | `/agency/invoices` | PASS | GST treatment panel opened and closed (GST confirmed; no banner) | `evidence/launch/screens/new/owner-mobile-agency-invoices.png` |
| owner | mobile | `/agency/reports` | PASS | Outstanding and ageing section shown | `evidence/launch/screens/new/owner-mobile-agency-reports.png` |
| owner | mobile | `/agency/drivers` | PASS | 5 employment card(s): licence masked, Reveal control present (not clicked) | `evidence/launch/screens/new/owner-mobile-agency-drivers.png` |
| owner | mobile | `/agency/consignments` | PASS | consignee panel shown; proof photos panel present | `evidence/launch/screens/new/owner-mobile-agency-consignments.png` |
| staff | mobile | `/agency/quote` | PASS | ok | `evidence/launch/screens/new/staff-mobile-agency-quote.png` |
| staff | mobile | `/agency/tally-export` | PASS | denied state shown (as expected) | `evidence/launch/screens/new/staff-mobile-agency-tally-export.png` |
| staff | mobile | `/agency/payables` | PASS | denied state shown (as expected) | `evidence/launch/screens/new/staff-mobile-agency-payables.png` |
| staff | mobile | `/agency/profitability` | PASS | denied state shown (as expected) | `evidence/launch/screens/new/staff-mobile-agency-profitability.png` |
| staff | mobile | `/agency/collections` | PASS | denied state shown (as expected) | `evidence/launch/screens/new/staff-mobile-agency-collections.png` |
| staff | mobile | `/agency/invoices` | PASS | denied state shown (as expected); note: HTTP 400 POST /rest/v1/rpc/agency_gst_treatment_read (+1 more); browser notes: 2 | `evidence/launch/screens/new/staff-mobile-agency-invoices.png` |
| staff | mobile | `/agency/reports` | PASS | content visible: this staff user has the finance scope | `evidence/launch/screens/new/staff-mobile-agency-reports.png` |
| staff | mobile | `/agency/drivers` | PASS | denied state shown in part of the page (staff scope) | `evidence/launch/screens/new/staff-mobile-agency-drivers.png` |
| staff | mobile | `/agency/consignments` | PASS | ok | `evidence/launch/screens/new/staff-mobile-agency-consignments.png` |
| driver | mobile | `/driver/dashboard` | PASS | dashboard heading present | `evidence/launch/screens/new/driver-mobile-driver-dashboard.png` |
| driver | mobile | `/driver/trip/:jobId` (landed /driver/trip/3ac3dcd1-1c76-4c5b-9ea5-e217a6ee5d91) | PASS | trip page heading and Delivery proof panel shown (no delivery submitted) | `evidence/launch/screens/new/driver-mobile-driver-trip-3ac3dcd1-1c76-4c5b-9ea5-e217a6ee5d91.png` |
| admin | mobile | `/admin/support-access` | PASS | form renders (1 form element(s)) | `evidence/launch/screens/new/admin-mobile-admin-support-access.png` |
| admin | mobile | `/admin/drivers` | PASS | driver approvals page heading shown | `evidence/launch/screens/new/admin-mobile-admin-drivers.png` |
| admin | mobile | `/admin/agencies` | PASS | agency approvals heading shown | `evidence/launch/screens/new/admin-mobile-admin-agencies.png` |
| owner | desktop | `/agency/quote` | PASS | lookup 411001 to 400001 ran; serviceability: "Serviceable by an active lane for Tata Ace (750 kg) on Smoke Client 79928, valid from 2026-12-03." | `evidence/launch/screens/new/owner-desktop-agency-quote.png` |
| owner | desktop | `/agency/tally-export` | PASS | XML disabled, CSV enabled, company-name hint shown (not clicked) | `evidence/launch/screens/new/owner-desktop-agency-tally-export.png` |
| owner | desktop | `/agency/payables` | PASS | 3 tabs (Vendors and bills / Payments / Driver advances); each opens without an error | `evidence/launch/screens/new/owner-desktop-agency-payables.png` |
| owner | desktop | `/agency/profitability` | PASS | period picker and table shown | `evidence/launch/screens/new/owner-desktop-agency-profitability.png` |
| owner | desktop | `/agency/collections` | PASS | range and totals visible; deposit list present: no rows to show | `evidence/launch/screens/new/owner-desktop-agency-collections.png` |
| owner | desktop | `/agency/invoices` | PASS | GST treatment panel opened and closed (GST confirmed; no banner) | `evidence/launch/screens/new/owner-desktop-agency-invoices.png` |
| owner | desktop | `/agency/reports` | PASS | Outstanding and ageing section shown | `evidence/launch/screens/new/owner-desktop-agency-reports.png` |
| owner | desktop | `/agency/drivers` | PASS | 5 employment card(s): licence masked, Reveal control present (not clicked) | `evidence/launch/screens/new/owner-desktop-agency-drivers.png` |
| owner | desktop | `/agency/consignments` | PASS | consignee panel shown; proof photos panel present | `evidence/launch/screens/new/owner-desktop-agency-consignments.png` |
| staff | desktop | `/agency/quote` | PASS | ok | `evidence/launch/screens/new/staff-desktop-agency-quote.png` |
| staff | desktop | `/agency/tally-export` | PASS | denied state shown (as expected) | `evidence/launch/screens/new/staff-desktop-agency-tally-export.png` |
| staff | desktop | `/agency/payables` | PASS | denied state shown (as expected) | `evidence/launch/screens/new/staff-desktop-agency-payables.png` |
| staff | desktop | `/agency/profitability` | PASS | denied state shown (as expected) | `evidence/launch/screens/new/staff-desktop-agency-profitability.png` |
| staff | desktop | `/agency/collections` | PASS | denied state shown (as expected) | `evidence/launch/screens/new/staff-desktop-agency-collections.png` |
| staff | desktop | `/agency/invoices` | PASS | denied state shown (as expected); note: HTTP 400 POST /rest/v1/rpc/agency_gst_treatment_read (+1 more); browser notes: 2 | `evidence/launch/screens/new/staff-desktop-agency-invoices.png` |
| staff | desktop | `/agency/reports` | PASS | content visible: this staff user has the finance scope | `evidence/launch/screens/new/staff-desktop-agency-reports.png` |
| staff | desktop | `/agency/drivers` | PASS | denied state shown in part of the page (staff scope) | `evidence/launch/screens/new/staff-desktop-agency-drivers.png` |
| staff | desktop | `/agency/consignments` | PASS | ok | `evidence/launch/screens/new/staff-desktop-agency-consignments.png` |
| driver | desktop | `/driver/dashboard` | PASS | dashboard heading present | `evidence/launch/screens/new/driver-desktop-driver-dashboard.png` |
| driver | desktop | `/driver/trip/:jobId` (landed /driver/trip/3ac3dcd1-1c76-4c5b-9ea5-e217a6ee5d91) | PASS | trip page heading and Delivery proof panel shown (no delivery submitted) | `evidence/launch/screens/new/driver-desktop-driver-trip-3ac3dcd1-1c76-4c5b-9ea5-e217a6ee5d91.png` |
| admin | desktop | `/admin/support-access` | PASS | form renders (1 form element(s)) | `evidence/launch/screens/new/admin-desktop-admin-support-access.png` |
| admin | desktop | `/admin/drivers` | PASS | driver approvals page heading shown | `evidence/launch/screens/new/admin-desktop-admin-drivers.png` |
| admin | desktop | `/admin/agencies` | PASS | agency approvals heading shown | `evidence/launch/screens/new/admin-desktop-admin-agencies.png` |
| owner | api | `GET /rest/v1/drivers?select=pan_number` | PASS | refused: HTTP 403 code 42501 | none |

## DATA-GAP (staging fixtures, not bugs)

None.

