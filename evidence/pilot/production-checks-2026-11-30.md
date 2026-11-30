# Pilot production checks, 2026-11-30

Project: truckopti-pilot, ref ekyposovbburubgnlfrl (https://ekyposovbburubgnlfrl.supabase.co)
Runner: `node scripts/prod/production_checks.mjs` (read-only). Anon key taken from the Supabase connector `get_publishable_keys` (legacy anon, enabled). Key not recorded here.
Script result: 25/26 checks passed.

## scripts/prod/production_checks.mjs

| Check | PASS/FAIL | Status |
|---|---|---|
| auth_health | PASS | 200 |
| edge_jwt_enforced:admin-backfill-invoice-delivery | PASS | 401 |
| edge_jwt_enforced:admin-portal-agencies | PASS | 401 |
| edge_jwt_enforced:admin-portal-contact | PASS | 401 |
| edge_jwt_enforced:admin-portal-dashboard | PASS | 401 |
| edge_jwt_enforced:admin-portal-drivers | PASS | 401 |
| edge_jwt_enforced:admin-portal-payouts | PASS | 401 |
| edge_jwt_enforced:admin-portal-subscriptions | PASS | 401 |
| edge_jwt_enforced:admin-portal-users | PASS | 401 |
| edge_jwt_enforced:agency-portal-billing | PASS | 401 |
| edge_jwt_enforced:agency-portal-dashboard | PASS | 401 |
| edge_jwt_enforced:agency-portal-drivers | PASS | 401 |
| edge_jwt_enforced:agency-portal-fleet | PASS | 401 |
| edge_jwt_enforced:agency-portal-jobs | PASS | 401 |
| edge_jwt_enforced:agency-portal-rates | PASS | 401 |
| edge_jwt_enforced:create-razorpay-order | PASS | 401 |
| edge_jwt_enforced:driver-kyc | PASS | 401 |
| edge_jwt_enforced:invoice-view | PASS | 401 |
| edge_jwt_enforced:phonepe-checkout | PASS | 401 |
| edge_jwt_enforced:phonepe-status | PASS | 401 |
| edge_jwt_enforced:verify-payment | PASS | 401 |
| edge_jwt_enforced:verify-razorpay-payment | PASS | 401 |
| razorpay_webhook_bad_signature (expects 400) | FAIL | 500 |
| erp_ingest_no_secret (expects 4xx) | PASS | 400 |
| anon_cannot_read_billing_settings | PASS | 401 |
| platform_gst_registered_callable | PASS | 200 (gst_registered=false) |

## Unauthenticated curl sweep (POST, no Authorization header, body {})

| Function | PASS/FAIL | Status |
|---|---|---|
| admin-backfill-invoice-delivery | PASS | 401 |
| admin-portal-agencies | PASS | 401 |
| admin-portal-contact | PASS | 401 |
| admin-portal-dashboard | PASS | 401 |
| admin-portal-drivers | PASS | 401 |
| admin-portal-payouts | PASS | 401 |
| admin-portal-subscriptions | PASS | 401 |
| admin-portal-users | PASS | 401 |
| agency-portal-billing | PASS | 401 |
| agency-portal-dashboard | PASS | 401 |
| agency-portal-drivers | PASS | 401 |
| agency-portal-fleet | PASS | 401 |
| agency-portal-jobs | PASS | 401 |
| agency-portal-rates | PASS | 401 |
| create-razorpay-order | PASS | 401 |
| driver-kyc | PASS | 401 |
| erp-ingest | PASS | 400 |
| invoice-view | PASS | 401 |
| phonepe-checkout | PASS | 401 |
| phonepe-status | PASS | 401 |
| razorpay-webhook | FAIL | 500 |
| verify-payment | PASS | 401 |
| verify-razorpay-payment | PASS | 401 |

## Failures

1. razorpay-webhook returns 500 instead of 400 for a request with no signature (script check razorpay_webhook_bad_signature and curl sweep). The function fails on an empty body rather than rejecting it cleanly. Needs a fix in the function's input handling, then a redeploy and re-run. Not yet investigated.

Note: the first run used a mistyped anon key from the chat and returned 401 for auth_health and the GST RPC. That run is superseded by this one.
