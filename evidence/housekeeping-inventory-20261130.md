# Housekeeping inventory, 2026-11-30 (read-only)

Scope: inventory only. No branch, worktree, stash, or file was deleted, moved, checked out, pruned, or stashed. Commands were read-only (git worktree list, git branch, git for-each-ref, git stash list/show, git rev-list, git cherry, git log, git status, git ls-files, git grep, gh pr list, du, ls, PowerShell attribute checks for junctions). Primary checkout: `D:/Github/Truck_Opti`, branch `main` at `5c54d9de`.

Junction check: none of the registered worktree paths, nor the `worktrees` folder, has a ReparsePoint attribute. No junctions were listed.

## 1. Registered worktrees (24 total, including primary)

| # | Path (under `D:/Github/0.dev-matrix/data/ai-work-factory/worktrees/` unless noted) | HEAD / branch | Dirty | Last commit | Suggestion |
|---|---|---|---|---|---|
| 0 | `D:/Github/Truck_Opti` (primary) | main `5c54d9de` | 2 lines: ` M docs/USER-REQUIREMENTS.md`, `?? generated-videos/` | 2026-11-29 | KEEP (owner's files, see section 6) |
| 1-11 | `builder-20260717031349-8fdb1f`, `builder-20260717031405-86b7c5`, `builder-20260717032521-564665`, `builder-20260717032527-81c044`, `builder-20260717160103-869722`, `builder-20260718034641-ba3f6d`, `builder-20260719042421-22fca6`, `builder-20260719042421-72a077`, `builder-20260719042837-07d226`, `builder-20260719042837-c63f1a`, `builder-20260719043318-c18c62` | `awf/builder-*` branches (one each) | clean (0) | 2026-07-17 / 07-18 | DROP after AWF cleanup. Branch patches already in main (section 2). Clean via AWF (owner exception), not by hand. |
| 12-13 | `factory-cl-Truck_Opti-build-error-handling-0`, `-1` | detached `91b50f76` | clean | 2026-10-26 | DROP after AWF cleanup (finished job, clean) |
| 14-15 | `factory-cl-Truck_Opti-build-logging-0`, `-1` | detached `91b50f76` | clean | 2026-10-26 | DROP after AWF cleanup (finished job, clean) |
| 16-17 | `factory-cl-Truck_Opti-build-versioning-0`, `-1` | detached `91b50f76` | clean | 2026-10-26 | DROP after AWF cleanup (finished job, clean) |
| 18 | `factory-cl-Truck_Opti-define-acceptance-0` | detached `91b50f76` | clean | 2026-10-26 | DROP after AWF cleanup (clean) |
| 19 | `factory-cl-Truck_Opti-define-acceptance-3` | detached `91b50f76` | clean | 2026-10-26 | DROP after AWF cleanup (clean) |
| 20 | `factory-cl-Truck_Opti-define-acceptance-6` | detached `91b50f76` | DIRTY: ` M README.md`, `A docs/ACCEPTANCE.md` | 2026-10-26 | KEEP until reviewed (uncommitted work) |
| 21 | `factory-cl-Truck_Opti-define-acceptance-7` | detached `91b50f76` | DIRTY: `A docs/ACCEPTANCE.md`, `A docs/acceptance.check.mjs` | 2026-10-26 | KEEP until reviewed (uncommitted work) |
| 22 | `factory-cl-Truck_Opti-define-scope-0` | detached `91b50f76` | clean | 2026-10-26 | DROP after AWF cleanup (clean) |
| 23 | `factory-cl-Truck_Opti-define-scope-2` | detached `91b50f76` | DIRTY: ` M README.md`, `A docs/SCOPE.md`, `A docs/scope_contract.test.mjs` | 2026-10-26 | KEEP until reviewed (uncommitted work) |

Counts: 24 registered (1 primary, 11 `awf/*` branch worktrees, 12 detached `factory-cl-*`). Dirty non-primary: 3 (`define-acceptance-6`, `define-acceptance-7`, `define-scope-2`). Clean non-primary: 20.

Unregistered folders: `D:/Github/0.dev-matrix/data/ai-work-factory/worktrees/` holds 194 entries, of which 23 are registered worktrees. That leaves 171 folders that git no longer knows about (for example `builder-20260728*`, `builder-20260802*`, `builder-20260810*`). Their dirty state and owners were not checked (out of the cheap-check scope). Suggestion: KEEP until the AWF audit reports them. Do not delete by hand, since they may hold unreviewed job output.

## 2. Branches other than main

Column key: ahead/behind vs main; "patch not in main" = `git cherry main <branch> | grep -c '^+'`. A value of 0 means every commit's patch-id is already in main.

### 2a. Local branches (13 besides main)

| Branch | Ahead / behind | Patch not in main | Last commit | Suggestion |
|---|---|---|---|---|
| `awf/builder-20260717031349-8fdb1f` | 0 / 261 | 0 | 2026-07-17 merge: empty contact draft guard | DROP (ancestor of main; has worktree #1) |
| `awf/builder-20260717031405-86b7c5` | 0 / 261 | 0 | 2026-07-17 merge: empty contact draft guard | DROP (ancestor; worktree #2) |
| `awf/builder-20260717032521-564665` | 0 / 257 | 0 | 2026-07-17 test(phonepe): isolate runtime configuration cases | DROP (ancestor; worktree #3) |
| `awf/builder-20260717032527-81c044` | 0 / 257 | 0 | 2026-07-17 test(phonepe): isolate runtime configuration cases | DROP (ancestor; worktree #4) |
| `awf/builder-20260717160103-869722` | 1 / 254 | 0 | 2026-07-17 test(errors): cover safe user-facing fallbacks | DROP (1 commit, patch already in main; worktree #5) |
| `awf/builder-20260718034641-ba3f6d` | 1 / 254 | 0 | 2026-07-18 fix(shipment): guarantee six-character IDs | DROP (1 commit, patch already in main; worktree #6) |
| `awf/builder-20260719042421-22fca6` | 0 / 254 | 0 | 2026-07-17 docs(state): close AI factory hardening day | DROP (worktree #7) |
| `awf/builder-20260719042421-72a077` | 0 / 254 | 0 | 2026-07-17 docs(state): close AI factory hardening day | DROP (worktree #8) |
| `awf/builder-20260719042837-07d226` | 0 / 254 | 0 | 2026-07-17 docs(state): close AI factory hardening day | DROP (worktree #9) |
| `awf/builder-20260719042837-c63f1a` | 0 / 254 | 0 | 2026-07-17 docs(state): close AI factory hardening day | DROP (worktree #10) |
| `awf/builder-20260719043318-c18c62` | 0 / 254 | 0 | 2026-07-17 docs(state): close AI factory hardening day | DROP (worktree #11) |
| `backup/cloud-sanitized-20260601-110912/Truck_Opti` | 6 / 317 | 6 | 2026-06-01 chore: cloud backup snapshot 2026-06-01 (sanitized) | KEEP until reviewed (backup; 6 commits not in main) |
| `copilot/demo-accounts-and-audit-fix` | 11 / 315 | 11 | 2026-06-09 chore: bump qs past DoS advisory (GHSA-q8mj-m7cp-5q26) | KEEP until reviewed (11 commits not in main; the qs advisory fix may still matter) |

### 2b. Remote branches on origin (other than origin/main)

| Branch | Ahead / behind | Patch not in main | Last commit | Linked PR | Suggestion |
|---|---|---|---|---|---|
| `origin/chore/to113-baseline-20260912` | 2 / 225 | 2 | 2026-09-12 docs(tasks): complete TO-113 baseline | #40 MERGED | KEEP until reviewed (squash-merged PR; cherry not reliable) |
| `origin/claude/compassionate-mccarthy-cymfwp` | 0 / 149 | 0 | 2026-11-03 docs(board): accept TO-143-D2 and TO-144-D2 | none | DROP candidate (ancestor of main) |
| `origin/claude/sunagents-kimi-glm-setup-kphdw7` | 0 / 283 | 0 | 2026-06-20 Add Claude Code skill doc for the subagent CLI | none | DROP candidate (ancestor of main) |
| `origin/copilot/to109-demo-accounts-v2` | 0 / 297 | 0 | 2026-06-09 feat: TO-109 4-digit OTP, demo accounts | none | DROP candidate (ancestor of main) |
| `origin/cursor/critical-bug-identification-03a8` | 0 / 285 | 0 | 2026-06-10 fix(security): restore agency portal auth checks | #31 MERGED | DROP candidate (ancestor of main) |
| `origin/cursor/critical-bug-investigation-3c93` | 0 / 297 | 0 | 2026-06-08 fix(security): close fleet update-truck cross-agency driver bypass | #28 MERGED | DROP candidate (ancestor of main) |
| `origin/cursor/critical-bug-investigation-50e9` | 1 / 265 | 0 | 2026-07-30 fix(security): enforce server-side job-offer OTP verification | #37 CLOSED, not merged | KEEP until reviewed (security fix; PR closed without merge, 1 commit) |
| `origin/cursor/critical-bug-investigation-8b28` | 0 / 297 | 0 | 2026-06-06 fix(security): close agency driver guard gaps | #27 MERGED | DROP candidate (ancestor of main) |
| `origin/cursor/critical-bug-investigation-b163` | 0 / 297 | 0 | 2026-06-09 fix(security): close fleet update-truck payout bypass | #30 MERGED | DROP candidate (ancestor of main) |
| `origin/dependabot/npm_and_yarn/apps/web/npm_and_yarn-b075104856` | 1 / 8 | 1 | 2026-11-28 chore(deps): bump npm_and_yarn group (2 dirs, 4 updates) | #51 OPEN | KEEP (open PR) |
| `origin/dependabot/npm_and_yarn/frontend/npm_and_yarn-51502b6267` | 1 / 266 | 1 | 2026-07-03 chore(deps-dev): bump npm_and_yarn group (1 dir, 2 updates) | #36 CLOSED, not merged | KEEP until reviewed (dependency decision pending) |
| `origin/dependabot/pip/apps/web/pip-18c674f953` | 1 / 265 | 1 | 2026-08-05 chore(deps): bump cryptography | #38 CLOSED, not merged | KEEP until reviewed (cryptography bump is a security item) |
| `origin/docs/readiness-results-20260912` | 4 / 221 | 4 | 2026-09-12 docs(readiness): close verified slices | #44 MERGED | KEEP until reviewed (squash-merged; cherry not reliable) |
| `origin/docs/to117-result-20260912` | 2 / 218 | 2 | 2026-09-12 docs(readiness): close TO-117 code slice | #47 MERGED | KEEP until reviewed (squash-merged) |
| `origin/fix/deployment-safety-20260912` | 7 / 220 | 7 | 2026-09-12 fix(deploy): bind Heroku remote to approved app | #45 MERGED | KEEP until reviewed (squash-merged; 7 commits) |
| `origin/fix/offline-first-ci-20260912` | 1 / 226 | 0 | 2026-09-12 fix(ci): validate supported offline-first frontend | #39 MERGED | DROP candidate (patch in main; PR merged) |
| `origin/fix/to115-auth-policy-audit-20260912` | 4 / 224 | 4 | 2026-09-12 fix(to115): audit enabled auth providers | #41 MERGED | KEEP until reviewed (squash-merged) |
| `origin/fix/to115-feature-aware-launch-smoke-20260912` | 3 / 223 | 3 | 2026-09-12 fix(to115): skip disabled email OTP fallback probe | #42 MERGED | KEEP until reviewed (squash-merged) |
| `origin/fix/to116-core-launch-smoke-20260912` | 4 / 222 | 4 | 2026-09-12 fix(to116): isolate optional cloud auth health | #43 MERGED | KEEP until reviewed (squash-merged) |
| `origin/fix/to117-payment-webhook-secret-20260912` | 4 / 219 | 4 | 2026-09-12 docs(to117): add payment provider handoff gates | #46 MERGED | KEEP until reviewed (squash-merged) |
| `origin/fix/to118-observability-audit-20260912` | 4 / 216 | 4 | 2026-09-12 test(to119): include frontend lint in maintained gates | #49 MERGED | KEEP until reviewed (squash-merged) |
| `origin/fix/to118-payment-error-boundary-20260912` | 5 / 217 | 5 | 2026-09-12 fix(to118): sanitize Razorpay verification errors | #48 MERGED | KEEP until reviewed (squash-merged) |
| `origin/fix/to118-react-router-7-18-3-20260912` | 4 / 215 | 4 | 2026-09-12 chore(to118): remove temporary lockfile workflow | #50 MERGED | KEEP until reviewed (squash-merged) |

Note on the squash-merged rows: the 2026-09-12 fix/docs/chore branches have their PRs marked MERGED, but git cherry shows their patches as absent from main. That is expected after squash merges, since the squash commit has a different patch-id. Confirming that each branch is contained in main needs a content check (for example `git diff --stat main origin/<branch>`), so they stay on KEEP here. They are strong drop candidates once the owner accepts that.

Other remote: `heroku/main` (behind 248, last 2026-09-11) and `heroku/HEAD`. KEEP: this is the deployment remote, not a cleanup target.

## 3. Stashes (3)

| Ref | Created | Subject | Files touched (git stash show --stat) | Suggestion |
|---|---|---|---|---|
| `stash@{0}` | 2026-09-12 | On main: sync-2026-09-12 full safety snapshot (tracked mods + untracked, tree restored after) | `.vscode/mcp.json` (31 lines changed), `frontend/src/pages/ContactPage.tsx` (+53) | KEEP until reviewed (safety snapshot; the stash name says it was taken on purpose) |
| `stash@{1}` | 2026-06-09 | WIP on (no branch): 6f5cc272 merge: document project completion gaps (copilot/identify-gaps) | 36 files, all deletions (1892 lines), mostly `.agents/.../supabase/references/*.md` and `assets/feedback-issue-template.md` | KEEP until reviewed (large deletion set; it looks like a skill-folder change that may be intended) |
| `stash@{2}` | 2026-05-17 | On main: park broad service-layer and agency-portal refactor 2026-05-17 | 33 files (+599 / -1467), including `frontend/src/pages/*Driver*`, `NewShipmentPage.tsx`, `supabaseApi.ts`, `server.js`, `supabase/functions/_shared/billing.ts` | KEEP until reviewed (parked refactor, not in main; contains live app code) |

No stash is a clear drop. A proposed next step: export each as a patch file (for example `git stash show -p stash@{2} > <path outside repo>`) so the owner can review before any `git stash drop`.

## 4. Pull requests (gh pr list --state all --limit 30)

Open (1): #51 `chore(deps): bump the npm_and_yarn group across 2 directories with 4 updates` (branch `dependabot/npm_and_yarn/apps/web/...`, updated 2026-11-28).

Recently closed without merge: #36 (dependabot frontend, 2026-11-28), #37 (cursor job-offer OTP, 2026-11-28), #38 (dependabot cryptography, 2026-11-28). These match the KEEP rows in section 2b.

Merged 2026-09-12 (squash): #39 to #50, which map to the remote fix/docs/chore branches in section 2b.

Merged 2026-06-30 and earlier: #22, #26, #27, #28, #30, #31 (security fixes). Closed unmerged 2026-06-05 and 2026-06-09: #23, #24, #25, #29, #32, #33, #34, #35.

Total returned: 30 (the gh limit). Older PRs may exist beyond this window.

## 5. Large tracked and untracked directories (du -sh)

| Path | Size | Tracked files | Who uses it |
|---|---|---|---|
| `apps/desktop` | 481 MB (not the 388 MB in the brief) | 290 tracked | Three prototypes: `G2G`, `TruckOpti_Microsoft`, `TruckOptimum`. README.md line 65 calls them earlier prototypes, not deployed. TASKS.md NEEDS YOU lists "approve archiving apps/desktop". Tracked `TruckOptimum/dist/logs` and `TruckOptimum/logs` files look like build or log output that should not be tracked. |
| `apps/web` | 123 MB | many | Flask prototype, also on the archive list in TASKS.md. |
| `frontend/node_modules` | 568 MB | not tracked (dependency install) | The frontend build. Safe to keep. |
| `frontend/dist` | 22 MB | not tracked | Build output. Regenerated by build. |
| `frontend/dist.zip` | 3.7 MB | check | Build artifact. Likely removable after owner check. |
| `generated-videos/` | 2.9 MB | untracked | Owner's (section 6). |
| `evidence/` | 5.0 MB | tracked (current folder) | Evidence folder. Keep. |
| `docs/` | 1.2 MB | tracked | Docs. Keep. |

Also in the root (not measured): `.venv`, `node_modules` (root, 26 Nov), `outputs/`, `reports/`, `logs/`, `screenshots/`, `closeout-logs/`, `agent-results/`, `.repowise`, `.code-review-graph`. The owner decides these in a later pass.

## 6. Primary checkout: modified and untracked files, likely owner

| Path | State | Likely owner | Action |
|---|---|---|---|
| `docs/USER-REQUIREMENTS.md` | modified (` M`) | Owner (Prakash) | Owner's. Listed, not judged. |
| `generated-videos/` (contains `20261126-155627-video.mp4`) | untracked (`??`) | Owner, generated 2026-11-26 | Owner's. Listed, not judged. |

No other modified or untracked files in the primary checkout (checked with `--untracked-files=all`).

## 7. Proposed cleanup list for one owner yes

Ordered by safety. Nothing below has been run. Each command is what I would run after your yes. Items marked KEEP until reviewed are not proposed for deletion.

1. Remove the 20 clean, finished worktrees (no unmerged uncommitted work). Preferred path: AWF cleanup, per the owner exception in CLAUDE.md, rather than hand commands. Hand form for the detached clean ones: `git worktree remove "D:/Github/0.dev-matrix/data/ai-work-factory/worktrees/factory-cl-Truck_Opti-build-error-handling-0"` (repeat for each clean path in section 1). Do not run `--force`.
2. Delete the 11 local `awf/*` branches, after step 1 (git refuses to delete a branch that a worktree still has checked out). Command: `git branch -d awf/builder-20260717031349-8fdb1f awf/builder-20260717031405-86b7c5 awf/builder-20260717032521-564665 awf/builder-20260717032527-81c044 awf/builder-20260717160103-869722 awf/builder-20260718034641-ba3f6d awf/builder-20260719042421-22fca6 awf/builder-20260719042421-72a077 awf/builder-20260719042837-07d226 awf/builder-20260719042837-c63f1a awf/builder-20260719043318-c18c62`. The `-d` flag refuses unmerged work; `-D` is not proposed.
3. Delete remote branches that are ancestors of main (ahead 0), not tied to an open PR: `git push origin --delete claude/compassionate-mccarthy-cymfwp claude/sunagents-kimi-glm-setup-kphdw7 copilot/to109-demo-accounts-v2 cursor/critical-bug-identification-03a8 cursor/critical-bug-investigation-3c93 cursor/critical-bug-investigation-8b28 cursor/critical-bug-investigation-b163`. (Remote write: needs the owner's yes.)
4. Delete `origin/fix/offline-first-ci-20260912` (1 commit, patch in main, PR #39 merged): `git push origin --delete fix/offline-first-ci-20260912`.
5. KEEP until reviewed: the 171 unregistered folders under `D:/Github/0.dev-matrix/data/ai-work-factory/worktrees/`. Remove them only after the AWF audit marks them finished: `node D:/Github/ai-work-factory/broker/cli.mjs audit D:/Github/Truck_Opti`.
6. Stop tracking build logs under `apps/desktop/TruckOptimum/dist/logs` and `apps/desktop/TruckOptimum/logs` (KEEP until reviewed; pick them up with the archive decision).
7. Archive `apps/desktop`, `apps/web`, and `.kilo` (TASKS.md NEEDS YOU item, TO-HYG-009). Only after the owner approves archiving, as its own change. KEEP until reviewed.
8. Local `backup/cloud-sanitized-20260601-110912/Truck_Opti` and `copilot/demo-accounts-and-audit-fix`: KEEP until reviewed (unmerged commits, and a backup).
9. Stashes `stash@{0}`, `stash@{1}`, `stash@{2}`: KEEP until reviewed. Export as patches first.
10. Remote branches tied to squash-merged PRs #39-#50 (section 2b rows marked KEEP until reviewed): KEEP until reviewed. Confirm contents, then delete in one batch.
11. `factory-cl-*` dirty worktrees (`define-acceptance-6`, `define-acceptance-7`, `define-scope-2`): KEEP until reviewed (uncommitted work).
12. Dependabot branches and PR #51: KEEP (open PR; owner decides, TO-HYG-009).
13. `origin/cursor/critical-bug-investigation-50e9`, `origin/dependabot/.../pip-18c674f953`, `origin/dependabot/.../frontend-51502b6267`: KEEP until reviewed (closed without merge; security items).

Owner yes requested: "Run steps 1 to 4 (clean worktrees, awf branches, seven remote ancestor branches, offline-first-ci). Nothing else."

Workspace: primary checkout has 2 owner-owned lines (section 6). No file in this inventory was written except this one.
