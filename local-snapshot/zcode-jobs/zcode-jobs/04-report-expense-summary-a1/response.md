Task complete. All three done-tests exit 0 and only the two allowed files were created.

**Files changed**
- `frontend/src/lib/reports/expenseSummaryReport.ts` (new) — exports `expenseSummaryReport(input)` and `expenseSummaryCsv(report)`.
- `frontend/src/lib/reports/expenseSummaryReport.test.ts` (new) — 11 vitest tests.

**Design notes**
- Money is exact integer paise throughout: `ExpenseRow.amount_paise` is used as-is (malformed fractional values truncated), `FuelLogRow.total_amount` (rupees) is converted with `Math.round(x * 100)`. Row totals, column totals and the grand total are sums of the same integer cells, so they add up exactly.
- The matrix has 8 fixed category rows — the seven canonical `EXPENSE_CATEGORIES` (imported from `agencyExpensesApi`) plus the extra `fuel_log` category for Fuel-page fills, which stays separate from expense-category `fuel`. Any category outside the canonical list is grouped as `other`.
- Month columns are the YYYY-MM months spanned by the inclusive `[from, to]` range (string-compared ISO days, matching `truckCostReport`), so empty months stay visible; if the range is unparseable or spans more than 24 months, columns fall back to the months seen in the data. Rows without a usable day are skipped and null/undefined input never throws.
- Top 5 trucks (expenses + fuel logs with a `truck_id`) sort by total descending, ties broken by RC number ascending (raw id for trucks missing from the roster); only trucks with a positive total are listed.
- CSV uses `csvDocument`/`paiseToPlain` from `csvSafe`: the matrix with a TOTAL row, a blank line, then the top-truck section; comma RCs get quoted and `=SUM(...)`-style RCs get the formula-guard prefix.
- One mid-run test fix: my first expectation had an arithmetic typo (430753 instead of 431753); the code was correct and the test constant was corrected.

**Verification evidence** (run from `frontend/`)
- `npx vitest run src/lib/reports/expenseSummaryReport` → 11 passed (11), exit 0
- `npx tsc --noEmit -p .` → exit 0, no errors
- `npx eslint src/lib/reports/expenseSummaryReport.ts src/lib/reports/expenseSummaryReport.test.ts --max-warnings 0` → exit 0, no warnings
- `git status --short` shows only the two allowed new files; nothing committed/pushed.

**Not verified:** no browser/UI run — the report is a pure function with no UI consumer yet, so the required done-test set fully covers it. No blockers.