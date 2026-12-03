Done. All done-tests pass and only the four allowed files were touched.

**Files created** (all new, nothing else in the worktree changed):
- `scripts/prod/backup_db.mjs` — reads `BACKUP_DB_URL` from env (never printed), exports every `public` user table plus `auth.users`, `auth.identities`, `storage.buckets`, `storage.objects` when readable, as `<out>/<timestamp>/<schema>.<table>.ndjson.gz` streamed through a server-side `DECLARE CURSOR` / `FETCH 1000` inside one repeatable-read transaction, and writes `manifest.json` with row counts, per-file sha256, column types and the `supabase_migrations.schema_migrations` versions. It refuses `--out` inside the repo and exits 1 on any error. `pg` is resolved exactly like `_realPg.mjs`/`_pgserver.mjs` resolve it (repo `node_modules`, then `RACE_MODULES`, default `D:/tmp/pgrace`).
- `scripts/prod/restore_db.mjs` — verifies every manifest sha256 first, then refuses a non-empty target unless `--force-empty-check-off`, checks the schema exists (points to `supabase db push`), loads tables in FK dependency order with `SET LOCAL session_replication_role = replica` inside one transaction per table (servers that deny it are warned once and loaded in dependency order alone), and prints `PASS/FAIL schema.table n/n` against the manifest. Target URL comes from `--target-url-env` (default `RESTORE_DB_URL`) and is never printed.
- `scripts/prod/backup_restore.test.mjs` — node:test; starts two embedded Postgres servers via `_pgserver.mjs`, applies a schema with jsonb/uuid/timestamptz/numeric/arrays/bytea/FK, seeds tricky rows (₹/emoji unicode, µs timestamps, a > 2^53 bigint, a jsonb scalar string, a binary blob with NUL), runs backup → restore → second backup and compares every table's lines byte-for-byte; asserts the tampered-file rejection, the non-empty-target refusal, and the repo-folder refusal. Skips with a clear install hint when `RACE_MODULES` lacks the modules.
- `docs/BACKUP-AND-RESTORE.md` — owner steps: `.env.backup` (git-ignored via the existing `.env.*` pattern) with the direct (port 5432) connection string, exact commands, Task Scheduler daily task writing into a Google Drive for Desktop folder, scratch-Supabase restore rehearsal, 7-daily + 4-weekly retention with a prune one-liner, and the limits (no schema, auth hashes only what the role can read, storage files not included, sequences not advanced — with the `setval` generator SQL).

Fidelity detail worth knowing: the backup pins `datestyle=ISO`/`timezone=UTC` and keeps raw server text for date/time/numeric/int8 columns, so microseconds, `numeric` precision and big integers survive round-trips; `bytea` is stored as an explicit `{"__bytea__": hex}` marker.

**Verification** (real commands, real exits): `node --test scripts/prod/backup_restore.test.mjs` → 6/6 pass, exit 0 (~4.4 s, with the default `RACE_MODULES=D:/tmp/pgrace` present on this machine); the same run with an invalid `RACE_MODULES` prints the skip message and exits 0; `npm run test:secrets` → `FAIL=0 … RESULT: PASS`, exit 0. Test cleanup verified: no data dirs or postgres processes left behind. One mid-run hiccup: killing a test run orphaned two postgres.exe processes, which I force-stopped before the clean passing run.

**Not verified here:** behavior against a real hosted Supabase (notably `auth.users` readability and the permission-denied branch of `session_replication_role` — on Supabase the `postgres` role isn't superuser, so restores there will use the warn-and-dependency-order fallback), and the Task Scheduler/Google Drive flow, which is owner-side and documented only.

```
Closing report
Goal: a Docker-free, pg_dump-free database backup/restore path for Truck_Opti
Pending before the goal: 1 point
1. Merge these 4 files into the canonical branch and do one real restore rehearsal against a scratch Supabase project | owner: agent or Prakash | for Prakash: approve the merge; the rehearsal itself is scripted in docs/BACKUP-AND-RESTORE.md
Waiting on Prakash: none (merge approval is the normal factory review step)
Workspace: clean — only the 4 allowed files, all new; no stray temp dirs or processes
Done this session: backup/restore scripts + end-to-end test + owner doc; node --test 6/6 and npm run test:secrets PASS
```