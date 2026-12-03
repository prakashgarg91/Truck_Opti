Done. All three glossary leftovers are fixed, verified, and the change stays exactly within the six allowed files (5 modified + 1 new).

## Changes (old -> new, visible text only)

**Source files:**
- `SaleOrdersPage.tsx` — document title: `Sale Orders - TruckOpti` -> `Sale orders - TruckOpti`
- `Dashboard.tsx` — section heading: `Recent Sale Orders` -> `Recent sale orders`
- `LandingPage.tsx` — feature card title: `3D Bin Packing` -> `Packing`

**Kept on purpose (capability prose, per the brief):** LandingPage's card description "3D bin packing with three optimisation methods", the hero subtitle, the "3D" hero stat, the "3D load plans before dispatch" checklist item, and the "3D packing plan" how-it-works step. Also left the non-visible JSX comment `{/* Recent Sale Orders */}` in Dashboard.tsx and the internal `recentSaleOrders` identifiers untouched, since the brief scoped to visible text.

**Tests:**
- `SaleOrdersPage.test.ts` — **new file** (none existed). Mounts the page with mocked `saleOrdersSupabaseApi`/`useSubscription` and asserts the document title plus the on-screen "Sale orders" heading with no title-case "Sale Orders" remaining.
- `Dashboard.test.ts` — added a test locking in `Recent sale orders` and asserting `Recent Sale Orders` no longer appears.
- `LandingPage.test.ts` — added a test asserting a feature-card heading equals `Packing`, `3D Bin Packing` is gone, and the lowercase capability prose survives.

## Verification (all run in `frontend/`)

- `npx vitest run src/pages/SaleOrdersPage.test.ts src/pages/Dashboard.test.ts src/pages/LandingPage.test.ts` — **3 files, 54 tests, all passed**
- `npx tsc --noEmit` — exit 0
- `npx eslint <the six files> --report-unused-disable-directives --max-warnings 0` — exit 0
- `git status` shows only the six allowed paths changed.

One note: the `act(...)` environment warnings in LandingPage.test.ts are pre-existing (that file never sets `IS_REACT_ACT_ENVIRONMENT`) and are unrelated to this change; my new test file follows Dashboard.test.ts and sets the flag. No commits were made, per the factory rules.