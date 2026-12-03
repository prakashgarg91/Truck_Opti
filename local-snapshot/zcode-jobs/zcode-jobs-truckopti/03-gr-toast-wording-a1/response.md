Glossary pass complete and verified. All three done-tests pass: vitest **56/56 tests** (25 consignments + 31 invoices), `tsc --noEmit` clean, `eslint --max-warnings 0` clean on the four changed files. The diff touches exactly the four allowed files (10 insertions, 10 deletions).

**The guarded string — changed, with grep evidence.** `Freight for GR ${gr.grNumber}` has no reader or matcher anywhere: a repo-wide grep across frontend, scripts, and supabase (ts/tsx/js/sql/py/sh/ps1/bat, node_modules excluded) found only the producer itself, the comment above it, and the test asserting the producer's output. The SQL migrations link invoices to consignments via the `gr_number`/`consignment_id` columns, never by parsing line descriptions, and no code anywhere does `description.includes/startsWith/LIKE` on it. Since nothing reads or matches it, the brief's condition for leaving it unchanged did not apply, so it was renamed (old rows already stored in the database keep their old text; they are displayed as-is and matched by column, not by text).

**Every old → new string (visible copy):**

*AgencyConsignmentsPage.tsx (toast, line 204)*
1. `` `GR ${result.grNumber} created` `` → `` `Consignment note ${result.grNumber} created` ``
2. `` `GR ${result.grNumber} was already created` `` → `` `Consignment note ${result.grNumber} was already created` ``

*AgencyInvoicesPage.tsx (notes and prefilled line description)*
3. `` `GR ${gr.grNumber} already has invoice ${billedBy.invoice_number}. Open that invoice instead of issuing another.` `` → `` `Consignment note ${gr.grNumber} already has invoice …` ``
4. `` `Freight for GR ${gr.grNumber}` `` → `` `Freight for Consignment note ${gr.grNumber}` ``
5. `` `The invoice in progress is for another client. Issue it or clear its lines first, then choose GR ${gr.grNumber} again.` `` → `` `… then choose Consignment note ${gr.grNumber} again.` ``
6. `` `GR ${gr.grNumber} belongs to a client with no agreement on the Clients page.` `` → `` `Consignment note ${gr.grNumber} belongs to a client …` ``
7. `` `One invoice bills one GR. Issue the invoice in progress or clear its lines first, then choose GR ${gr.grNumber} again.` `` → `` `One invoice bills one consignment. … then choose Consignment note ${gr.grNumber} again.` `` — this is the second occurrence of the listed "choose GR X again" pattern (same note); the bare "one GR" also named the record, so it became "one consignment"

*Non-visible, same file:* the doc comment `one "Freight for GR" line` → `one "Freight for Consignment note" line` (kept accurate above the changed producer).

*Test expectations updated to match:*
8. `'GR AGY/2026-27/000001 created'` → `'Consignment note AGY/2026-27/000001 created'`
9. `'Freight for GR AGY/2026-27/000001'` → `'Freight for Consignment note AGY/2026-27/000001'`
10. `'One invoice bills one GR'` → `'One invoice bills one consignment'`

**Left unchanged, deliberately:** bare "GR" prose that names the paper document rather than the record and wasn't in the brief — "Create a GR for an order…", "No GR has been created yet.", "No GRs match these filters." (Consignments page), "a Freight line for the GR" (Invoices section blurb), and the aria-label `Open invoice … for GR ${gr.grNumber}` (Invoices page; a test still selects on it). Also the test's mocked API error string `'Failed to create GR'`, which is mock input, not page copy. Flag these to the supervisor if a fuller sweep is wanted.

**Journey-selector impact: none.** Zero hits outside `frontend/` for any changed phrase, so the supervisor's selector update is a no-op for these strings. I did not run the full frontend suite or journey scripts (out of scope per the brief); nothing else could not be verified.