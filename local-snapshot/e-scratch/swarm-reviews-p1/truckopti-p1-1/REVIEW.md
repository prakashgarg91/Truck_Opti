# TruckOpti independent review

Candidate `da5eec03e8a6738099b8198c058c430f7a26ebef` in `E:/scratch/truckopti-ultra`, compared with `E:/scratch/truckopti-base3`.

Overall: **FIX — 0 P0, 0 P1, 3 P2**

| Area | Verdict | Evidence |
| --- | --- | --- |
| Correctness | FIX | The migration and current source agree. The supplied build can still show the old limits. |
| Security, trust, path and link containment, command execution | PASS | The changes add a fixed SQL update and local test inputs. The reviewed paths add no new authority or application command execution. The read-only secret-pattern scan found zero failures or warnings. |
| Data loss | PASS | The Starter row retained its ID and prices. Reapplying the migration left the tested catalog unchanged. The rejected order import persisted no orders. |
| Races | PASS | The limit update is one SQL statement. The import continues to acquire the per-agency quota lock. A transaction-level probe checked lock acquisition on the current guard. |
| Docs | FIX | Current sales and cutover material still gives the old Starter allowances. |
| Tests | FIX | The raised staff cap made two exclusion assertions insensitive to the regressions they describe. |

## Findings

1. **P2 — The shipped sales material understates the new Starter allowance.** `docs/sales/SALES-CHECKLIST.md:59` and `docs/sales/LANDING-COPY.md:106` give 3 trucks and 2 staff. `docs/PRODUCTION-CUTOVER.md:281` repeats the 3-truck figure, and `docs/legal/SUBSCRIPTION-POLICY-DRAFT.md:17` still lists 3 trucks, 2 staff and 6 drivers. **Failing input:** use the sales checklist to quote the ₹499/month plan and its 14-day trial to an agency with 5 trucks and 3 staff. The checklist excludes that agency, while the migrated version permits both counts on Starter. Update the current reference copy to match the approved allowances and date any historical figures that need to be retained.
2. **P2 — Two staff tests now pass when the guard counts ineligible seats.** `scripts/subscription_limits.db.test.mjs:862` and `:869` still seed one active seat and request one more. **Failing inputs:** one active member plus one revoked member, or one active member plus an invitation with `status='expired'` and a future `expires_at`. In each case request one seat. A faulty guard counts the excluded row and returns success because `1 + 1 + 1` equals the new cap of 3. I removed the corresponding status filters from the SQL loaded by scratch copies of both batteries. The base failed B61/B62 (100/102, exit 1), and the candidate passed both (102/102, exit 0). Seed two active seats in each case so the excluded row affects the result.
3. **P2 — The supplied static build retains the old pricing fallback.** `frontend/dist/index.html:42` loads `frontend/dist/assets/index-CCWiuTmP.js:60`, whose Starter fallback contains `users:2,trucksManaged:3,shipmentsPerMonth:50`. **Failing input:** serve the candidate snapshot through `server.js:18`, visit `/pricing`, and have the plans request fail or return an empty list. `frontend/src/pages/PricingPage.tsx:52` selects the fallback in that case, and the supplied bundle gives 3 trucks, 2 staff and 50 monthly shipments instead of 6, 3 and 200. This finding concerns the ignored `frontend/dist` in the supplied snapshot. The documented hosting build regenerates it. Rebuild before using that snapshot for preview or distribution.

## Earlier findings rechecked

The adjacent review directories contained earlier briefs and a pilot diff, with no earlier `REVIEW.md` to replay. I checked the relevant subscription findings recorded in `docs/review-20261035-drift.md`. These checks concern code already present in the base.

- The earlier ERP/order-import lock inversion and serialization of status-only writes are addressed in the current guard. In an open transaction for an active Growth agency, `record_add`, `settle` and `erp` each left zero advisory locks. `order_import` acquired one. This checks the reported lock path in one session.
- The ERP error-mapping discrepancy remains. Passing `{ok:false,error:'subscription_read_only'}` or `{ok:false,error:'subscription_feature_not_in_plan'}` as the RPC result to `mapErpOutcome` returned HTTP 422 in both cases, while the mapper documents 403.
- The documented expense replay behavior remains. I recorded a toll expense, expired its agency's subscription in the fixture and retried with the same key. The retry returned `SB002` and the original expense remained the only row for the key.
- Replaying the older ERP seed assignment reset an explicit Growth `erp_enabled=false` override to `true`. The billing settings singleton rejected a direct `DELETE` with SQLSTATE `23000`, so that attempted route to the empty-settings case failed.

## Verification

- `diff -ruN -x node_modules -x out -x .git` exited 1 for differences. The eight source, test and documentation changes match the candidate commit. The full comparison also includes 111 generated text entries, seven generated binary entries and one local proof log. `git diff --check HEAD^ HEAD` exited 0.
- Direct Node database suites exited 0: agency 101/101, journey 148/148, limits 102/102, Starter 11/11. The Starter suite applied all 81 migrations in PGlite. Direct Vitest for `src/config/pricing.test.ts` exited 0 with 21/21 tests.
- Independent PGlite replay upgraded the seeded Starter row from 3/2/6/50 to 6/3/12/200 with the same ID and prices. Replaying it again left the tested catalog unchanged. The augmented journey exited 0 with 151/151 cases. It imported 198 distinct orders into a trial that already had two and separately verified that a 199-order batch returned `SB001` with the original two rows intact.
- The repository scanner's rules, run against the checkout and its existing output from a scratch copy, reported 0 failures and 0 warnings across 1,452 tracked text files, 104 built JavaScript or HTML files and the proof log. The database probes used a single local session. Hosted, browser and multi-session behavior were outside the verification performed.
- Scratch work stayed in the review workspace. The review did not invoke `npm test`, install dependencies, rebuild the supplied frontend output, or use a recursive delete.
