Done. Both new files are in place and all three done-tests exit 0.

**Files changed** (only the two allowed paths, both new):
- `frontend/src/lib/reports/tyreReport.ts` — pure `tyreReport(input)` and `tyreReportCsv(report)`
- `frontend/src/lib/reports/tyreReport.test.ts` — 10 vitest tests

**What it does:**
- One row per tyre (stock and retired included, deduped by id, sorted by serial then id) with serial, brand, size, status, purchase cost (rupees), life km, cost per 1000 km (null when life km is 0), and current truck RC + position taken from the tyre row when its status is `fitted` (RC blank if that truck isn't in the truck list).
- Life km reuses the existing `tyreLifeKm` from `frontend/src/lib/fleetCare.ts` — events are mapped to its camelCase `TyreEventLike` shape and sorted into `(event_on, created_at)` order first, since that function requires event order. No logic duplicated.
- Per-brand summary: total tyre count (including never-run tyres), average life km and mean cost per 1000 km computed only over tyres with life > 0 (null when none has run), sorted best-cost-first with no-life brands last, then brand name.
- `tyreReportCsv` uses `csvDocument` from `accounting/csvSafe.ts`: tyre table, blank separator line, then the brand summary section; blank cells for nulls.
- Never throws on empty or malformed input: missing arrays default to empty, non-finite costs/odometers are treated as 0, non-string fields coerced — same `finite`/`num` pattern as `truckCostReport.ts`.

**Verification** (run from `frontend/`): `npx vitest run src/lib/reports/tyreReport` — 10/10 passed, exit 0; `npx tsc --noEmit -p .` — exit 0; `npx eslint ... --max-warnings 0` — exit 0. `git status --short` shows only the two allowed files.

**Tests cover** the required cases plus a few robustness ones: empty and missing-array input, no-events tyre (life 0, null cost per 1000 km), retired/stock inclusion, life across two fits with a rotate, out-of-order events, brand averages ignoring 0-life tyres with best-first sorting, unknown fitted truck, NaN inputs, and CSV escaping (comma serial quoted, `=`-prefixed brand guarded, null cells blank).

Nothing left unverified; no blockers hit.