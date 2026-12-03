Everything is green. Final verification sweep is complete — here is the full report.

## Summary

The Starter plan now carries the owner-approved 2026-11-29 limits — 6 trucks, 3 staff, 12 drivers, 200 shipments/orders per month — in one new idempotent migration, with every database battery, frontend test, typecheck and lint passing. Prices, Growth and Professional are untouched, and the 14-day trial inherits the raise automatically because it reads the same Starter plan row.

**The column that feeds the 'orders' limit is `subscription_plans.shipments_monthly`.** `subscription_entitlement_snapshot` builds `limits.orders_month` from it (20261026000000, re-declared unchanged by 20261035000000) and `agency_subscription_assert`'s `order_import` branch reads the same column (20261027000000 line 125, re-declared by 20261035000000) — so one UPDATE covers both the guard and the entitlement JSON.

### Files changed (all within the allow list)

| File | Change |
|---|---|
| `supabase/migrations/20261129000000_starter_limits.sql` | NEW — idempotent `UPDATE ... SET trucks_limit=6, users_limit=3, drivers_limit=12, shipments_monthly=200 WHERE tier='starter'`; no prices touched |
| `scripts/subscription_starter_limits.db.test.mjs` | NEW battery, 11 cases (ST01–ST11), full-chain boot like the journey batteries |
| `scripts/subscription_limits.db.test.mjs` | Boot now also applies the new plan-limits file after 027 (same out-of-order pattern it already used for the 028 settings file) with a `requirePlans()` gate; boundary numbers updated |
| `scripts/subscription_agency.db.test.mjs` | Boot applies the plan-limits file after 026, gated; S01.15 and S01.74 updated |
| `scripts/subscription_journey.db.test.mjs` | Staff journey extended to fill the new limit: a real 3rd seat (viewer) invited and accepted, the *4th* invite refused |
| `frontend/src/config/pricing.ts` | Starter `limits`: users 2→3, trucksManaged 3→6, shipmentsPerMonth 50→200; `targetAudience` → "Small transport agencies with up to 6 trucks" |
| `frontend/src/config/pricing.test.ts` | Starter row 3/2→6/3 and a new shipmentsPerMonth column (200/500/2000) in the plan-facts table |
| `docs/TO-152-rulings.md` | Section 1 Plans line records the 2026-11-29 raise, reason, and unchanged prices in one sentence |

`frontend/src/types/database.types.ts` needed no edit (no schema change; drift check confirms).

### Assertion changes, old → new

**subscription_limits.db.test.mjs** — B28 addTrucks 3→6; B31 order_import 51→201; B32/B34/B38 addTrucks 3→6 ("3 of 3"→"6 of 6"); B39 addActiveStaff 1→3; B43/B45/B49/B50/B51/B53/B55/B57/B90 addTrucks 3→6 (4th truck→7th truck; count stays 3→6); B44/B52/B54 2-of-3→5-of-6 (addTrucks 2→5); B46 bulk 3→6 allowed; B47 bulk 4→7 refused; B48 DETAIL limit/used 3/3→6/6 (also B50); B58 staff 0+2→0+3; B59 1 active+1 pending (limit 2, used 2)→2 active+1 pending (limit 3, used 3); B63 2-active-of-2→3-active-of-3 (third→fourth); B64 invite fixture 1 active→2 active (2 of 2→3 of 3); B66 trucks_limit 3→6, drivers_limit 6→12 ("6 = 2×3"→"12 = 2×6"); B67 addDrivers 5→11; B68 addDrivers 6→12, DETAIL 6/6→12/12; B69 5+ended→11+ended; B70 6 drivers/7th→12 drivers/13th; B71 import 50→200; B72 import 51→201, DETAIL limit 50→200; B73 30+20+1→120+80+1, DETAIL 50/50→200/200; B74 60→240 old orders, room 50→200; B75/B76 50→200 at the IST month boundary; B92 Y 3→6 trucks, X 0+3→0+6; B95/B96 addTrucks 3→6; B102 addActiveStaff 2→3 ("staff full").

**subscription_agency.db.test.mjs** — S01.15 drivers_limit 6→12; S01.74 entitlement limits trucks 3→6, staff 2→3, drivers 6→12, orders_month 50→200.

**subscription_journey.db.test.mjs** — new seat-3 invite case; refused invite third→fourth (`used === S.plan.staff` stays dynamic); accepts 2→3; active-membership rows 2→3.

**pricing.test.ts** — starter `[499, 4990, 3, 2]` → `[499, 4990, 6, 3, 200]` (growth/professional rows unchanged values, new shipments column added).

No assertion was weakened: every boundary case still sits exactly at limit / limit+1.

### Verification (all exit 0)

- `node scripts/subscription_starter_limits.db.test.mjs` — 11/11.
- All **47** `scripts/*.db.test.mjs` run one by one: 46 OK on the sweep; `subscription_journey` initially failed 2 cases (fixtures sized to the old staff limit), fixed as above, re-run 148/148. Zero failures remain.
- `node scripts/db_types_drift.check.mjs` — PASS, no drift (as expected, no schema change).
- `cd frontend && npx vitest run src/config` — 32/32; full `npx vitest run` — 145 files / 3083 tests passed.
- `npx tsc --noEmit -p .` — clean; `npx eslint src/config/pricing.ts src/config/pricing.test.ts --max-warnings 0` — clean (the only ESLint config in the repo is `frontend/eslint.config.js`, which does not cover `scripts/*.mjs`).

### Places still showing the old numbers (outside my allow list)

- `frontend/src/pages/PricingPage.test.ts:40` — DB mock fixture `trucks_limit: 3, shipments_monthly: 50, users_limit: 2` (tests don't assert these values, so they still pass; updating the mock would keep it honest).
- `docs/sales/SALES-CHECKLIST.md:59` — "Up to 3 trucks and 2 staff".
- `docs/TO-152-subscription-gap.md:71` — gap table "Starter 3 trucks / 2 staff".
- `docs/PRODUCTION-CUTOVER.md:281` — pilot note "Starter (3 trucks) is for single-truck owners".
- `docs/audit-2026-11-18/customer-public.md:6,157` — historical audit snapshot of the 2026-11-18 state (arguably should stay as-was).
- Seed rows in `supabase/migrations/20260108000000_subscriptions.sql:39` and `20260212000000_production_setup.sql:158` intentionally untouched per instruction; the new migration overrides them (verified: `migration_replay` battery passes).

Could not verify: hosted/PostgREST behaviour (PGlite is local-only evidence, same class as all existing batteries); no live database was contacted.

```
Closing report
Goal: Raise Starter plan limits to 6 trucks / 3 staff / 12 drivers / 200 orders with prices unchanged
Pending before the goal: 3 points
1. Merge this worktree's 8 changed files into main | owner: master agent | for Prakash: nothing — reviewed merge only
2. Old numbers remain in 5 out-of-scope files (listed above, e.g. docs/sales/SALES-CHECKLIST.md:59, PricingPage.test.ts:40 mock) | owner: agent | for Prakash: approve a follow-up slice to update sales/gap/cutover copy; I recommend yes
3. Rollout reminder: the migration only changes live data once `supabase db push`/migration apply runs (owner-gated) | owner: Prakash | for Prakash: apply 20261129000000_starter_limits.sql in the next deploy window — recommend yes
Waiting on Prakash: 1 (point 3)
Workspace: clean — only the 8 allowed files changed; no stray files left
Done this session: Starter limits raised end-to-end (migration + 4 batteries + pricing config + rulings), 47/47 db batteries, 3083 frontend tests, tsc/eslint/drift all green
```