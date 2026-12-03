Done. The made-up GST figure is removed from the billing function, tests prove it, and the full harness passes (267/267).

**Files changed** (only the two allowed):
- `supabase/functions/agency-portal-billing/index.ts:78` — `gstDue` is now `const gstDue = 0` with a comment explaining that the platform seller is not GST-registered and freight GST is the agency's own business, so TruckOpti never invents a figure; the key is kept for the frontend.
- `scripts/edge-harness/agency-portal-billing.test.mjs` — new file (none existed for this function), styled after `agency-portal-scopes.test.mjs`. Three tests: gstDue is 0 for a non-zero month total (12350.5, where the old formula would have said 618), gstDue is 0 for a large total (500000 → old formula 25000) while thisMonth/pending/totalPaid still sum correctly, and delivered jobs still map with unwrapped shipment fields.

**Verification:** `npm run test:edge-harness` → typecheck clean, 267 tests pass, 0 fail. Running the new file alone: 3/3 pass. `git status` confirms no other files touched.

**Frontend finding (reported, not edited — out of scope):** `frontend/src/pages/AgencyBillingPage.tsx:207` unconditionally renders a summary card labeled **"GST Due (5%)"** from `summary.gstDue`. With gstDue now always 0, the page will show a red "GST Due (5%)" card reading ₹0.00, which looks wrong and should be removed or relabeled. Relatedly, the same page still invents 5% figures client-side: export rows include a "GST 5% (INR)" column computed at `AgencyBillingPage.tsx:84`, and the PDF statement prints a "GST (5%)" line at `AgencyBillingPage.tsx:152` — same class of made-up GST, flagged for the supervisor to decide on.

**Not verified:** nothing skipped; I did not run the frontend build/tests since no frontend file changed.