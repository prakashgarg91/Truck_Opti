# Database backup and restore (no Docker, no pg_dump)

These scripts back the production database up and restore it again using only Node and the
`pg` package over your Supabase connection string. Nothing needs Docker or the `pg_dump`
binary, because neither is installed on this machine.

- Backup: `scripts/prod/backup_db.mjs` — every readable table to `<schema>.<table>.ndjson.gz`
  (one JSON object per line, gzip) plus a `manifest.json` with row counts, a sha256 per file
  and the migration versions that were applied at backup time.
- Restore: `scripts/prod/restore_db.mjs` — verifies the hashes, refuses a non-empty target,
  loads the data in foreign-key order and prints PASS/FAIL per table against the manifest.

## One-time setup

Install the `pg` package where the scripts find it (pick one):

```powershell
npm i pg
```

Run that inside the repository folder. Alternatively install it in the scratch module
folder the repo's other database tools already use (`D:\tmp\pgrace`): `npm i pg` there —
the scripts check the repository first and then that folder (`RACE_MODULES`).

Put the connection string in a git-ignored env file. In the repository root, create a file
named `.env.backup` (the `.env.*` pattern is already git-ignored, so it can never be
committed):

```
BACKUP_DB_URL=postgresql://postgres.XXXX:YOUR_PASSWORD@aws-0-region.pooler.supabase.com:5432/postgres
RESTORE_DB_URL=postgresql://postgres.XXXX:SCRATCH_PASSWORD@aws-0-region.pooler.supabase.com:5432/postgres
```

`BACKUP_DB_URL` is the production connection string: Supabase dashboard → your project →
Connect → Connection string → URI. Use the **direct/session connection (port 5432)**, not
the pooled transaction connection (port 6543): the backup streams through a database cursor,
which needs one session for the whole run. `RESTORE_DB_URL` is only needed for a restore
rehearsal and stays empty until then. If the password contains special characters, URL-encode
it in the string. The scripts never print these values.

## Back up now

From the repository folder:

```powershell
node --env-file=.env.backup scripts/prod/backup_db.mjs --out "G:\My Drive\TruckOptiBackups"
```

Each run creates one timestamped folder (`G:\My Drive\TruckOptiBackups\20261129-063000\`).
The script refuses to write inside the repository — backups belong on the Google Drive for
Desktop synced folder (or another disk outside the repo). Exit code 0 means every table was
exported and the manifest was written; anything else prints the error and exits 1.

## Schedule it daily with Windows Task Scheduler

Create a small launcher in the repository root, saved as `daily-backup.cmd` (a local file,
not committed):

```bat
@echo off
cd /d E:\your\repository\folder
node --env-file=.env.backup scripts/prod/backup_db.mjs --out "G:\My Drive\TruckOptiBackups"
```

Then register the daily task:

1. Press Win+R, run `taskschd.msc`.
2. Right pane → **Create Task** (not Basic Task). Name: `TruckOpti daily DB backup`.
3. **Triggers** tab → New → Daily, e.g. 06:30.
4. **Actions** tab → New → Start a program → program: the full path of `daily-backup.cmd`;
   "Start in": the repository folder.
5. **Conditions** tab → tick "Start only if the following network connection is available"
   (any). Leave everything else default. OK, enter your Windows password.

Google Drive for Desktop syncs the folder in the background afterwards. To check the task
later: Task Scheduler → run it manually once and confirm a new timestamped folder appears in
Drive.

## Restore rehearsal into a scratch Supabase project

Do this once after the first backup, and again after any large migration — it is the only
real proof a backup works.

1. Create a fresh scratch project on supabase.com (same region as production). Its database
   is empty.
2. Create the schema by pushing the repo's migrations (this restores tables, functions and
   policies — the backup only carries data):

   ```powershell
   supabase link --project-ref YOUR_SCRATCH_REF
   supabase db push
   ```

3. Put the scratch project's direct connection string (port 5432) into `.env.backup` as
   `RESTORE_DB_URL`.
4. Restore the newest backup folder from Drive:

   ```powershell
   node --env-file=.env.backup scripts/prod/restore_db.mjs --from "G:\My Drive\TruckOptiBackups\20261129-063000" --target-url-env RESTORE_DB_URL
   ```

5. Expect one `PASS schema.table n/n` line per table and a final `restore ok`. Spot-check a
   few tables in the scratch dashboard, then delete the scratch project.

The restore refuses to run into a target that already has rows. Only pass
`--force-empty-check-off` when you deliberately want to load into a used database.

## Retention

Keep **the last 7 daily backups plus 4 weekly** (each week, copy the newest daily folder
into a `weekly` subfolder and keep four of those). Google Drive keeps its own deleted-file
history for a limited time, so also copy one monthly backup to a different place (external
disk or another cloud folder) when convenient. To prune old daily folders by hand in
PowerShell (keeps the newest 7):

```powershell
Get-ChildItem "G:\My Drive\TruckOptiBackups" -Directory | Where-Object Name -match '^\d{8}-\d{6}' | Sort-Object Name -Descending | Select-Object -Skip 7 | Remove-Item -Recurse
```

## Limits — read before relying on this

- **No schema.** Tables, functions, triggers, RLS policies and roles come from the
  migrations (`supabase db push`), never from the backup. Restore = push migrations first,
  then data.
- **Auth logins may not fully survive.** Only what `auth.users` / `auth.identities` expose
  to the connecting role is backed up (the manifest lists them as skipped when the role
  cannot read them, and GoTrue password hashes are usually not readable). After a real
  disaster restore, some users may need a password reset.
- **Storage files are not included.** `storage.buckets` / `storage.objects` give the
  metadata only. Download the bucket files themselves separately (Supabase dashboard →
  Storage, or the CLI) and keep that export next to the database backups.
- **Sequences are not advanced.** After restoring into a fresh project, before inserting
  new rows into tables with `bigserial`/`serial` ids, run this in the Supabase SQL editor,
  then execute the `SELECT setval(...)` lines it prints:

  ```sql
  SELECT format('SELECT setval(%L, GREATEST(COALESCE((SELECT MAX(%I) FROM %I.%I), 0) + 1, 1), false);',
                pg_get_serial_sequence(format('%I.%I', n.nspname, c.relname), a.attname),
                a.attname, n.nspname, c.relname)
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0
    JOIN pg_depend d ON d.objid = a.attrelid AND d.objsubid = a.attnum AND d.deptype = 'a'
    JOIN pg_class seq ON seq.oid = d.refobjid AND seq.relkind = 'S'
   WHERE n.nspname = 'public';
  ```

- **Per-table, not per-database.** Each table loads in its own transaction; a mid-restore
  failure leaves earlier tables loaded. Restart after fixing, with `--force-empty-check-off`
  or a re-pushed empty target.
