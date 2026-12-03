Done. `autoPlan` is implemented and all three done-tests pass.

**Files changed** (only the two allowed paths, both new):
- `frontend/src/lib/truckSelection/autoPlan.ts` — pure `autoPlan(orders, trucks, options)`. It sorts orders heaviest-first (ties by `orderId`), ranks each order with `rankTrucks` against the trucks still free in the plan, assigns the top-ranked truck and removes it from the pool so a truck serves one order per plan. Trucks in `options.busyTruckIds` (set or array, from `busyTrucks.ts`) never enter the pool. Each unassigned order gets a single reason composed from rankTrucks' split suggestion, or its per-truck exclusion reasons, or pool-exhaustion text, plus `"<label>: Already on a job"` for busy trucks that would otherwise have qualified. Malformed rows (missing ids, bad weights) never throw.
- `frontend/src/lib/truckSelection/autoPlan.test.ts` — 14 vitest tests: more orders than trucks, no double-booking, heaviest-first matters with one shared truck, busy-truck exclusion (set and array, alone and mixed with exhaustion), empty/null inputs, empty fleet, malformed order, deterministic repeat and input-order independence, too-heavy order carrying the split suggestion, and exclusion-reason pass-through.

**Verification** (run from `frontend/`, all exit 0):
- `npx vitest run src/lib/truckSelection/autoPlan` → 14 passed
- `npx tsc --noEmit -p .` → clean
- `npx eslint src/lib/truckSelection/autoPlan.ts src/lib/truckSelection/autoPlan.test.ts --max-warnings 0` → clean

**Not verified / notes:** nothing left unverified for this scope; I did not commit (per rules) and `git status` shows only these two new files. One design choice worth flagging for review: output lists are in planning order (heaviest first), and when rankTrucks proposes a split that explanation takes precedence over per-truck exclusion reasons in the unassigned text.