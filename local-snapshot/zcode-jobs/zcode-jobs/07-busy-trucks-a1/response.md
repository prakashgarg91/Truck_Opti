Task 07 complete. All three done-tests pass with exit code 0.

**Files changed** (both new, inside the allowed scope — `git status` shows nothing else):
- `frontend/src/lib/truckSelection/busyTrucks.ts` — exports `busyTruckIds(jobs, trucks)` returning a `ReadonlySet<string>` of truck ids whose assigned driver has an active job, `busyReason(job)` returning `'Already on job <shipment_ref | id>'`, plus `isActiveJob` and `ACTIVE_JOB_STATUSES`.
- `frontend/src/lib/truckSelection/busyTrucks.test.ts` — 15 vitest tests.

**Key derivation (from code, not guessed):** the status vocabulary comes from the `agency_jobs_status_check` constraint in `supabase/migrations/20260305011000_create_agency_jobs.sql` and the `JobFilter`/`STATUS_CONFIG` in `AgencyJobsPage.tsx`: exactly `pending, accepted, in_transit, delivered, cancelled`. Active = `accepted` or `in_transit` — there is no separate `assigned`/`completed` string (assigned is accepted-with-driver; completed is delivered). Input interfaces are minimal structural types (`driver_id?`, `shipment_ref?`) that the service `AgencyJob` and `FleetTruck` satisfy directly, following the `AssignableTruckInput` pattern in `candidates.ts`; blank/null ids are ignored and null/undefined lists yield an empty set, so nothing throws on malformed input.

**Verification evidence:** `npx vitest run src/lib/truckSelection/busyTrucks` → 15/15 passed; `npx tsc --noEmit -p .` → exit 0; `npx eslint <both files> --max-warnings 0` → exit 0.

**Tests added** cover the five required cases (no jobs; delivered/cancelled ignored; two active jobs on one driver marking all his trucks; busy driver with no truck; truck with no driver) plus pending-with-stray-driver, blank/missing driver ids, null/undefined lists, malformed rows, the full status table, and `busyReason` reference/id fallbacks.

**Not verified:** no caller uses `busyTruckIds` yet (wiring into the Assign modal is a later task); runtime behaviour was verified only through unit tests, not in a browser. Codegraph had no index for `E:/scratch/truckopti-swarm3`, so I fell back to Grep/Read as permitted.

```
Closing report
Goal: TruckOpti agency portal — truck selection that avoids drivers already on active jobs
Pending before the goal: 1 point
1. Wire busyTruckIds/busyReason into the AgencyJobsPage Assign modal (UI usage) | owner: agent | for Prakash: next worker task, recommend proceeding
Waiting on Prakash: 0
Workspace: clean (only the two scoped new files, uncommitted as required)
Done this session: busyTrucks.ts + 15 tests, all gates green
```