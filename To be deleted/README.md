# To be deleted

These files were found unused on 2026-12-09 and parked here for the owner to review and delete. Nothing
here is used by the app, build, tests or deploy. Each item keeps its original relative path under this
folder, so it can be put back with `git mv` if it turns out to be needed.

| Original path | Why it was moved |
|---|---|
| `outputs/` | One browser-agent run dump from 2026-06-09 (script, step files, task file); nothing references it. |
| `screenshots/` | Four PNGs from 2026-01-08, tracked by accident (the folder is git-ignored); no file names them. |
| `webwright-test/` | One-off browser-agent experiment from 2026-06-09; nothing outside the folder references it. |
| `plans/` | Two bug-report files from 2026-04/05 about the legacy `apps/` prototypes; no references. |
| `tools/qdrant_gap_audit.py` | Wrapper that delegates to a script outside the repo; no references. |
| `infra/` | Old Dockerfile for the legacy `apps/web` Python image; deploys use the root `Dockerfile`. |
| `START-AUTONOMOUS-DEV.bat` | Launcher for an unattended agent loop (2026-06-09); no references. |
| `check_syntax.py` | Compiles one script using a hardcoded machine path; no references. |
| `verify_syntax.py` | Near-duplicate of `check_syntax.py`; no references. |
| `runtime-error-loop.ps1` | Wrapper for a `0.dev-matrix` script that no longer exists; no references. |
| `start_preview.py` | Build-and-preview helper with a hardcoded machine path; `npm run dev` covers this. |
| `test_otp_contract.sh` | Three-line PowerShell script with a `.sh` name; duplicate of `scripts/test-otp-contract.ps1`. |
| `scripts/legacy-tests/` | Four Python tests and two CSVs for the legacy `apps/web`; not run by CI or any npm script. |
| `scripts/python/` | Two old Python test scripts; no references. |
| `scripts/windows/` | `.bat` launchers for the legacy desktop prototype; referenced only by each other. |
| `scripts/qa/run_screenshot_test.sh` | Drives legacy `apps/web` screenshot tests; not in CI or package.json. |
| `scripts/bug_mapper.py` | Scans the legacy `apps/web`; no references. |
| `scripts/enhanced_bug_mapper.py` | Scans the legacy `apps/web`; no references. |
| `scripts/live_button_audit.py` | No references; `npm run test:live-buttons` runs a different script. |
| `scripts/live_button_deep_audit.py` | No references; `npm run test:live-buttons` runs a different script. |
| `scripts/patch-antigravity-settings.mjs` | Patches a local IDE settings file; unrelated to the product. |
| `scripts/test-otp-contract.ps1` | Three-line wrapper around one vitest file that `npm test` already runs. |
| `docs/login-email-entered.md` | Raw Playwright page dump from 2026-03-06, not documentation; no references. |
| `docs/login-mobile-375px.md` | Raw Playwright page dump from 2026-03-06, not documentation; no references. |
| `docs/login-page-otp-ready.md` | Raw Playwright page dump from 2026-03-06, not documentation; no references. |
| `docs/code-review/2026-04-18-supabase-admin-role-rls-review.md` | 27-line dated review note; no references. |
