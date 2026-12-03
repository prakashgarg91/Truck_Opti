Done. All done-tests pass with exit 0, and only the two allowed files changed.

## Summary

**Files changed**
- `frontend/src/pages/AgencyJobsPage.tsx` — added the "Suggest trucks for all" feature
- `frontend/src/pages/AgencyJobsPage.test.ts` — added a 9-test describe block

**What was built**
- **Button** in the page header, rendered only when at least one accepted job has no driver, gated with the exact Assign Driver pattern (`disabled={!gate.canDispatch} title={gate.dispatchTitle}`).
- **Click flow**: reuses the page's existing `fetchAvailableDrivers` (now returns the loaded list, `null` on failure), builds `PlannableOrder`s through the same `orderFromJob` helper, candidates through `candidateFromAssignableTruck` (both extracted into shared `orderOfJob`/`candidateOfDriver` adapters also used by the Assign modal), computes `busyTruckIds(jobs, trucks)` and runs `autoPlan`. The plan is snapshotted in state, so assigning one row never reshuffles the table.
- **Dialog** copying the Assign Driver pattern: `role="dialog" aria-modal="true"` labelled heading, focus moves in on open, Escape closes, Tab/Shift+Tab trapped (the existing keydown handler was extracted into a shared `dialogKeyDown` both dialogs use), focus returns to the trigger button. It shows the exact caveat line *"Based on type, capacity, documents, reservations and current jobs. Distance is not considered."*, then a table: job (ref, route, weight), suggested truck and driver, reasons, and unassigned rows ("No truck suggested" + the autoPlan reason). Loading shows `role="status"`, failure shows `role="alert"` with Try again.
- **Per-row Assign** calls `agencyJobsApi.assignDriver(jobId, driver.id)` exactly like the modal, one at a time (all rows disable while one is in flight), shows inline "Assigned" or "Failed to assign driver" per row, and refetches the board. Nothing is ever assigned without a click.

**Tests added** (all in the existing `createElement`/`act` style): button hidden with no unassigned jobs; dialog opens with aria-modal, labelled title, caveat, one suggestion and its reason; Assign calls the API once with `('job-a', 'driver-1')` and keeps the dialog open; failed row shows the error and keeps the button; Escape closes and returns focus; Tab/Shift+Tab trapped; unassigned job shown with the split reason; a truck whose driver is on an active job is skipped with "Already on a job"; button disabled with explanation when dispatch is locked.

**Verification** (run from `frontend/`, all exit 0)
- `npx vitest run src/pages/AgencyJobsPage src/lib/truckSelection` → 5 files, **140 tests passed** (all 46 pre-existing page tests still pass)
- `npx tsc --noEmit -p .` → clean
- `npx eslint src/pages/AgencyJobsPage.tsx src/pages/AgencyJobsPage.test.ts --max-warnings 0` → clean

**Not verified**: visual rendering in a real browser at mobile/desktop widths (no browser check was in the task's done-test list; all checks were jsdom-based).

Closing report
Goal: add a "Suggest trucks for all" auto-plan dialog to the agency Jobs page
Pending before the goal: 0 points
Waiting on Prakash: 0
Workspace: clean (only the two allowed files modified; no new files, no stray output)
Done this session: implemented the suggest-all button + dialog with per-row assign and 9 new tests; vitest/tsc/eslint all green