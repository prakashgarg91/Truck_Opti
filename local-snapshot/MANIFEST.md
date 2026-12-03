# Local snapshot 2026-12-03 — Truck Opti material that existed only on the owner's PC

Branch: local-snapshot-2026-12-03, based on main at e4a8813. This repository is PUBLIC: only text that is safe to publish is included. Nothing was deleted or changed on the PC.

## What is in this branch
- evidence/staging/hosted-smoke-2026-12-02.json — hosted staging smoke run of 2026-12-02 (was untracked).
- local-snapshot/briefs/ — ZCode brief sets (briefs-day2, briefs-pilot, briefs-pilot2, briefs-truckopti-ultra) and the file list used by the planner.
- local-snapshot/zcode-jobs/ — job.json, prompt, response, result and patch.diff of the Truck Opti ZCode swarm jobs (reports, fleet availability, auto-plan, billing, pilot items, starter limits). Several already landed on main; the patch files are the record, not instructions to apply.
- local-snapshot/e-scratch/ — scratch helper scripts and measurements from E:\scratch (perf-tools, secfix-tools, icon-tools, tools, edits, before screenshots' measurements, swarm review notes and the journey probe scripts).
- local-snapshot/d-scratch-nm/tools — edit helper scripts from D:\scratch-nm.

## Local-only git history (NOT pushed; listed by name only)
Local branches with commits that are not on GitHub (19 commits, 2026-05-18 to 2026-07-18):
- awf/builder-20260717031349-8fdb1f @ 5739b45b
- awf/builder-20260717031405-86b7c5 @ 5739b45b
- awf/builder-20260717032521-564665 @ 0fb8bb2d
- awf/builder-20260717032527-81c044 @ 0fb8bb2d
- awf/builder-20260717160103-869722 @ 5430ae9a
- awf/builder-20260718034641-ba3f6d @ 38fe03e9
- awf/builder-20260719042421-22fca6 @ 98520fc2
- awf/builder-20260719042421-72a077 @ 98520fc2
- awf/builder-20260719042837-07d226 @ 98520fc2
- awf/builder-20260719042837-c63f1a @ 98520fc2
- awf/builder-20260719043318-c18c62 @ 98520fc2
- backup/cloud-sanitized-20260601-110912/Truck_Opti @ dc5e1bbd
- copilot/demo-accounts-and-audit-fix @ c5f2c8cc

Local stashes (not pushed):
- stash@{0}: On main: sync-2026-09-12 full safety snapshot (tracked mods + untracked, tree restored after)
- stash@{1}: WIP on (no branch): 6f5cc272 merge: document project completion gaps (copilot/identify-gaps)
- stash@{2}: On main: park broad service-layer and agency-portal refactor 2026-05-17

Git worktrees still registered for this repo: 12 under D:/Github/0.dev-matrix/data/ai-work-factory/worktrees (AWF builder/factory branches, all based on old commits).

## Left out on purpose (see the chat report for reasons)
Secrets and env files (.env.*, .mcp.json, settings.local.json); APK, zip and dist builds; node_modules and the scratch node_modules copy; screenshots and the generated video; logs over 1 MB; files holding the owner's email or phone number; the uncommitted +349-line docs/USER-REQUIREMENTS.md; agent memory notes; vibe-code ZCode jobs found in the same job folder.
