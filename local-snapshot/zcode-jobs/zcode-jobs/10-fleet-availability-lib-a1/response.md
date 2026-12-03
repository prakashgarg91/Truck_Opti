Done. The fleet availability library is implemented and all three done-tests exit 0.

**Files changed** (both new, within the allow list; `git status` shows nothing else touched):
- `frontend/src/lib/fleetAvailability.ts` — `classifyTrucks(trucks, now, busyIds)` and `summarise(rows)`
- `frontend/src/lib/fleetAvailability.test.ts` — 19 tests

**Implementation notes:**
- The input type `FleetTruckInput` reads both spellings structurally, so `TruckCandidate` (camelCase) and `AssignableTruckRpcRow` / the mapped modal row (snake_case, `payload_kg` as number or string) all pass without an adapter; both are exercised in tests via type-only imports from `scoreTrucks` and `agencyPortalApi`.
- Priority is exactly as specified: maintenance → blocked_documents (any doc expired *before* today, so expiry-today stays valid) → on_job (id in `busyIds`) → reserved (window covers `now`, half-open like `scoreTrucks`) → unavailable (`is_available === false` or status `'inactive'`) → available. Each row carries the human `reason`, `capacityKg`, `nextFreeAt` (latest end among covering reservations, ISO, else null) and `docsExpiringSoon` (not-yet-lapsed docs within 30 days inclusive of day 30, in insurance/fitness/PUC/permit order).
- Dates compare as UTC calendar days, matching `scoreTrucks`. Everything is defensive and deterministic: null/blank-id rows and unreadable windows/dates are dropped rather than guessed, and an unparseable `now` leaves the reservation and document checks unevaluated instead of throwing or reading the clock.

**Tests added:** every state, the full priority cascade on one truck, expiry-today validity, the 30-day boundary (day 30 in, day 31 out), empty/null input, null expiries, plus half-open reservation boundaries, multi-window `nextFreeAt`, malformed rows, and `summarise` counts/capacity.

**Verification (run from `frontend/`):** `npx vitest run src/lib/fleetAvailability` → 19 passed; `npx tsc --noEmit -p .` → exit 0; `npx eslint src/lib/fleetAvailability.ts src/lib/fleetAvailability.test.ts --max-warnings 0` → exit 0.

**Not verified:** nothing beyond these gates — no UI consumer was wired (out of scope for this brief), and codegraph was unavailable for the primary checkout (not indexed), so I read the two named source files directly instead.