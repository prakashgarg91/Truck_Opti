All done-tests pass and only the four allowed files changed. Work complete.

**Summary**

Files changed (all in `frontend/src/lib/truckSelection/`):
- **`scoreTrucks.ts`** — `TruckCandidate` gains optional `pucExpiry`/`permitExpiry` (YYYY-MM-DD; null/undefined never blocks), and two new hard filters excluding with reasons `PUC expired on <date>` / `Permit expired on <date>` when the date is strictly before the drop day — identical semantics to insurance/fitness, so an expiry exactly on the drop day stays valid. Header doc comment updated to name the new documents.
- **`candidates.ts`** — `AssignableTruckInput` gains `pucExpiry`/`permitExpiry`; `candidateFromAssignableTruck` maps them through the same `dateOrNull` helper as insurance/fitness (blank string → null).
- **`scoreTrucks.test.ts`** — new tests: PUC filter, permit filter, and expiry-on-drop-day + null/undefined never blocks.
- **`candidates.test.ts`** — new tests: passthrough with blank-date handling, and two end-to-end tests where an expired PUC/permit date from the table excludes the truck through the scorer.

One existing test needed a minimal edit: the full-object `toEqual` in `candidates.test.ts` now expects `pucExpiry: null, permitExpiry: null`, because the mapper always returns those keys (`toEqual` compares non-undefined keys, so the test would fail otherwise). The assertion's intent is unchanged.

Verification (run from `frontend/`, all exit 0): `npx vitest run src/lib/truckSelection src/pages/AgencyJobsPage` — 3 files, 102 tests passed; `npx tsc --noEmit -p .` — clean; `npx eslint src/lib/truckSelection --max-warnings 0` — clean.

Could not verify / needs a follow-up outside my scope: the feature is not yet wired into the page. `AgencyJobsPage.tsx:140-151` calls `candidateFromAssignableTruck` without passing `d.puc_expiry`/`d.permit_expiry`, and its caveat at line 755 still reads "Not checked here: PUC and permit expiry…" (asserted by `AgencyJobsPage.test.ts:756`). That file is outside my allow list, so the filters stay dormant there until the master adds `pucExpiry: d.puc_expiry, permitExpiry: d.permit_expiry` and updates the caveat text with its test in one slice.

```
Closing report
Goal: PUC and permit expiry block truck suggestions exactly like insurance and fitness
Pending before the goal: 1 point
1. Wire pucExpiry/permitExpiry into AgencyJobsPage.tsx suggestion call and update the "Not checked here" caveat + its page test | owner: agent (master slice; file outside this brief) | for Prakash: approve the page-wiring slice, recommendation yes — it is the last step
Waiting on Prakash: 0
Workspace: clean (only the 4 allowed files modified, verified via git status)
Done this session: PUC/permit hard filters + mapping + 7 new tests, all done-tests exit 0
```