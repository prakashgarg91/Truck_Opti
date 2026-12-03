Done. The truck cost report is implemented, tested, and passing all three gates, with only the two allowed files touched (`git status` shows just the new `frontend/src/lib/reports/` folder).

**Files created**
- `frontend/src/lib/reports/truckCostReport.ts` — `truckCostReport(input)` and `truckCostReportCsv(report)`, pure (no React/network/clock), plus the input/row/totals types.
- `frontend/src/lib/reports/truckCostReport.test.ts` — 10 vitest tests.

**Semantics implemented** (units verified against the DB migration `20261130010000_fuel_tyre_management.sql` and `formatRupees` usage in `AgencyFuelPage.tsx`)
- Fuel `total_amount`/`price_per_litre` and tyre `cost` are `numeric(12,2)` **rupees**; `ExpenseRow.amount_paise` is **paise**, converted to rupees. All money rounded to two decimals.
- One row per truck (deduped by id, sorted by RC number), zero rows for trucks with no activity; inclusive `YYYY-MM-DD` string-range filtering on `filled_on`, `spent_on` and fit-event `event_on`.
- Km run = max − min odometer of the truck's fuel logs in range, 0 with fewer than two usable readings; cost per km = total/km, `null` when km is 0. Totals row sums every column and derives its own cost per km.
- Two documented judgement calls: expense rows of category `fuel` are excluded from "other expenses" so fuel is never double-counted with fuel logs, and a tyre's purchase cost lands on a truck when it has a `fit` event dated in the range (once per truck, joined to `TyreRow.cost` by id).
- CSV goes through `csvDocument`/`csvCell` from `accounting/csvSafe.ts`, so `= + - @`-leading cells and comma cells are neutralised; CRLF with trailing newline, matching `payrollCsv` conventions.

**Tests cover**: empty input and missing arrays (no throw), inactive truck listed with zeros, both date boundaries for fuel/expense/tyre-fit, cost-per-km maths and the single-fill null case, paise conversion, fuel-category exclusion, tyre cost counted once per truck, NaN-poisoning resistance, RC-number row ordering, and CSV escaping of an RC with a comma and one starting with `=`.

**Verification (run from `frontend/`, all exit 0)**: `npx vitest run src/lib/reports/truckCostReport` → 1 file, 10 tests passed; `npx tsc --noEmit -p .` → clean; `npx eslint src/lib/reports/truckCostReport.ts src/lib/reports/truckCostReport.test.ts --max-warnings 0` → clean.

**Not verified**: nothing left unverified for this slice — the functions are pure and fully covered by the passing gates; wiring the report into a page/CSV download button is outside this brief's allow-list.