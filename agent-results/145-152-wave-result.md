# Wave result — TO-145..TO-152 (consolidated, written 2026-11-28)

The 2026-11-17..19 waves built the TO-145..152 scope but no per-task result file existed (the work contract's
"GPT-6 reviews before the task becomes DONE" has no visible record for this wave; review rulings that do exist are
`docs/TO-152-rulings.md`, `docs/CONTRACT-AUDIT-2026-11-17.md`, `docs/FABLE-RULINGS-2026-11-17-B.md`,
`docs/FABLE-RULINGS-2026-11-18-C.md`). This file consolidates what was delivered and what was verified, per task,
so the board rows can point somewhere. Scope attribution follows the TASKS.md 2026-11-17 checkpoint.

| Task | Delivered (from the 2026-11-17 checkpoint + migrations) |
|---|---|
| TO-145 | Sales-order import, load plans, client approval (`agency_order_import` 50/50, `agency_load_plans` 101/101 batteries) |
| TO-146 | GR/LR custody proof events: consignments with exactly-once proof events, idempotency keys, expected-version conflict refusals (`agency_consignments` 64/64, `invoice_consignment_link` 43/43) |
| TO-147 | Trip tracking, stoppages, incidents (`agency_tracking` 74/74; driver trip ↔ agency job link for opt-in location sharing, migration `20261039`) |
| TO-148 | Freight invoices record-only + one invoice per consignment (`20261042`), GST invoicing, credit/refund notes (`agency_invoices` 74/74, `subscription_gst` 93/93) |
| TO-149 | Expenses, fuel, maintenance (`agency_expenses` 107/107) |
| TO-150 | Payroll settlement (`agency_payroll` 114/114) |
| TO-151 | Normalized order API + ERP connector and `erp-ingest` Edge function (`agency_erp_connector` 67/67; erp-ingest verify_jwt off, own secret) |
| TO-152 | Platform subscriptions/billing/entitlements, plan-limit guard (enforcement OFF by default), Razorpay webhook, expiry sweeps, billing UI, admin subscriptions (`subscription_*` suites incl. write guards 231/231) |

## Verification tiers (what actually ran)

1. **Local (2026-11-17..20):** PGlite suites, edge write guard 23/23, real-PostgreSQL race suites
   (`new_commands` 9/9, `subscription` 8/8), Node Edge harness (Razorpay/ERP/portal functions type-checked and
   executed), frontend unit suites, tsc/eslint/build clean. Re-verified 2026-11-27/28 on the current tree
   (`logs/release-gates/2026-11-27T035017Z.md` and the 2026-11-28 slice battery).
2. **Hosted staging (2026-11-19/20/23):** all migrations applied, 23 Edge functions on real Deno, cron sweeps,
   hosted smoke 135/135 (three dates), Razorpay TEST checkout + webhook (bad/missing signature, replay,
   duplicate, wrong amount, refund credit note), failed-payment and GST-flip proofs, enforcement-switch
   rehearsal (22 checks). Evidence: `evidence/staging/`.
3. **Honest not-proven (unchanged):** nothing at production tier; no live money; no real-user/device/ERP proof.
   Those stay owner-gated under TO-153 / `docs/PRODUCTION-CUTOVER.md`.

## Post-wave corrections (2026-11-28)

- Growth plan support level corrected to email-only (owner ruling `docs/FABLE-RULINGS-2026-11-18-C.md` §3,
  confirmed 2026-11-28): config + test pins + forward migration `20261128000000_growth_support_email.sql`;
  marketing GPS claims reworded to trip/opt-in-location copy.
