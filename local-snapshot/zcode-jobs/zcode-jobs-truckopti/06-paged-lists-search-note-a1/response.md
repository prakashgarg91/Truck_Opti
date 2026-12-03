Done. All checks pass and only the eight allowed files are modified.

**What changed**

Each of the four admin list pages now renders one polite, display-only line — `Search and export cover the rows loaded so far. Load more to include the rest.` — as a `<p role="status">` in the page's existing muted `text-xs text-slate-500 dark:text-slate-400` style, gated on `!loading && !loadError && hasMore`. Paging behaviour is untouched.

- `frontend/src/pages/AdminAgenciesPage.tsx` — note under the search box inside the sticky header.
- `frontend/src/pages/AdminUsersPage.tsx` — note directly below the search/role-filter row.
- `frontend/src/pages/AdminDriversPage.tsx` — note below the search box (kept outside the `relative` search div so the absolutely-positioned icon stays aligned); CSV button in the header is untouched.
- `frontend/src/pages/AdminContactPage.tsx` — note below the filter tabs (this page has no search box or export; text kept verbatim per the brief).

**Tests added** — one new `describe` per test file (16 tests total): has_more true → note shown with exact text; false → hidden; plus hidden while loading and in the error state, matching the brief's visibility rule.

**Verification (real results)**

- `npx vitest run` on the four page tests: **4 files, 124 tests passed** (up from 108 before my additions).
- `npx tsc --noEmit`: clean.
- `npx eslint` on all eight files with `--max-warnings 0`: clean.
- `git status --short`: exactly the eight allowed files, nothing else.

**Not verified / notes:** no browser screenshot pass (not part of the done-test). The `act(...)` environment warnings in the Drivers test output are pre-existing (that file predates this change and doesn't set `IS_REACT_ACT_ENVIRONMENT`). No MCP context tools were needed — the brief's allow-list named the files exactly, so I read them directly.