All three done-tests pass with exit 0. Work complete.

**Summary**

- `frontend/src/lib/reports/fuelEfficiencyReport.ts` (new): pure `fuelEfficiencyReport(input)` that maps `FuelLogRow` snake_case rows to `FuelLogLike` and reuses `truckFuelStats` for per-truck fills/km-per-litre (no reimplementation). Each row carries `truckId`, roster `label` (RC number), `fills`, `kmPerLitre`, amount-weighted `averagePricePerLitre`, `totalLitres`, and `lowEfficiency` — flagged only when ≥3 trucks have a km/L and the truck's value is strictly more than 15% below the fleet median (epsilon-guarded so "exactly 15% below" does not flag). Report also carries `fleetMedianKmPerLitre`, `fleetAveragePricePerLitre`, `fleetTotalLitres`. Rows sorted worst efficiency first, unknown km/L last, ties by truck id. `fuelEfficiencyReportCsv(report)` builds the spreadsheet via `csvDocument` from `accounting/csvSafe`. Malformed rows are skipped; empty/undefined input yields an empty report without throwing.
- `frontend/src/lib/reports/fuelEfficiencyReport.test.ts` (new): 9 vitest tests covering empty/missing input, fewer-than-3-trucks never flags, the 15% boundary (8.5 vs median 10 → no flag; 8.4 → flag), single fill → null km/L, sort order with tie and null last, fleet price weighting, malformed rows, and CSV neutralising a leading `=`.
- Verification, run from `frontend/`: `npx vitest run src/lib/reports/fuelEfficiencyReport` — 9/9 passed; `npx tsc --noEmit -p .` — exit 0; `npx eslint <both files> --max-warnings 0` — exit 0.
- Not verified: codegraph had no index for the primary checkout (reported error, fell back to direct reads of the named files — no broad scans). `git status` shows only the new `frontend/src/lib/reports/` folder; nothing outside the allowed paths was touched.

```
Closing report
Goal: pure fuel-efficiency report for Truck_Opti (per-truck km/L, prices, low-efficiency flag, CSV)
Pending before the goal: 1 point
1. Master review + merge of this worktree's two new files into the canonical branch | owner: agent | for Prakash: nothing needed
Waiting on Prakash: 0
Workspace: clean (only the allowed new files, uncommitted)
Done this session: fuelEfficiencyReport + CSV + 9 tests, all gates exit 0
```