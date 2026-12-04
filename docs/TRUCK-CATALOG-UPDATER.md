# Truck catalog updater (roadmap #65)

`scripts/trucks/update_catalog.mjs` turns a reviewed CSV of truck models into a reviewed SQL file for
`public.trucks`. It has no dependencies, never connects to a database, and never runs the SQL it writes.

## Files

| File | Purpose |
| --- | --- |
| `scripts/trucks/models.csv` | The reviewed input. One row per model, each value cited from the maker's spec page. |
| `scripts/trucks/update_catalog.mjs` | Validates, diffs, writes SQL, optionally checks source links. |
| `scripts/trucks/update_catalog.test.mjs` | `node:test` unit tests with inline fixtures. |
| `scripts/trucks/out/<date>.sql` | Generated output. Git-ignored. Review, then run by hand. |

## Input format

Header (exact order, required):

```
maker,model,payload_kg,cargo_length_m,cargo_width_m,cargo_height_m,source_url,checked_on
```

Optional extra columns: `code` (overrides the derived code), `name_hi`, `cost_per_km`.

- `payload_kg`: plain number in kg, 500 to 60000. No unit suffix ("2.5T" is rejected).
- `cargo_*_m`: plain number in metres, 1 to 15. A value over 15 gets a hint that it is probably mm or ft.
- `source_url`: https only, no spaces. Must be the maker's own spec page for that model.
- `checked_on`: `YYYY-MM-DD`, the date you read the page.
- `code` defaults to `maker + model` slugged (`Eicher` + `14ft` gives `eicher_14ft`). Set `code` explicitly
  when the derived code differs from an existing row (for example `ashok_19ft`).
- Lines starting with `#` are comments.

Rule: if a value cannot be cited from the maker's page, leave the whole row out.

## Usage

```
node scripts/trucks/update_catalog.mjs                          # validate models.csv, diff against repo seed
node scripts/trucks/update_catalog.mjs --current live.json      # diff against rows exported from the live table
node scripts/trucks/update_catalog.mjs --check-links            # also HEAD each source_url (exit 3 if not 200)
node scripts/trucks/update_catalog.mjs --out <file> --date YYYY-MM-DD
node --test scripts/trucks/update_catalog.test.mjs              # tests
```

On Node 24, `node --test scripts/trucks/` fails because directory arguments are no longer accepted; pass the file.

`live.json` is a JSON array of rows with the columns `code, name, name_hi, length, width, height, capacity,
cost_per_km` (the same select the app uses). Export it yourself from the Supabase dashboard. The script does
not fetch it.

Without `--current`, the baseline is the repo seed parsed from `frontend/src/lib/truckCatalog.ts`. That is
the seed, not the live table, so use `--current` before running anything against production.

## Output

The SQL is wrapped in `BEGIN; ... COMMIT;`. Each statement has a source comment:

- New model: `INSERT`. Needs `cost_per_km` because the column is NOT NULL. Without it the model is listed
  as BLOCKED and left out.
- Changed spec (`length`, `width`, `height`, `capacity`): `UPDATE ... WHERE code = ...`. Cost and name are
  never touched.
- Rows in the table but not in the CSV are listed and left unchanged. The script never deletes.

Exit codes: 0 ok, 1 validation or schema error (nothing written), 2 usage error, 3 a source URL is not HTTP 200.

## Review and rollback

1. Read `out/<date>.sql`. Check each source URL and value against the maker's page.
2. Run it by hand in the Supabase SQL editor on the approved project. Never through this script.
3. Rollback: re-run the update with the previous values from the `--current` export or the seed.

## Scheduled link check

`--check-links` flags pages that moved (404) or changed to a non-200 response. Run it on a schedule from a
local machine or a cloud session, not from paid CI minutes. A flag means a human re-reads the page before
any row is changed. The check cannot tell whether the spec itself changed, only whether the page responds.

## Known gaps

- `public.trucks` in the migrations has no `source_url` or `verified_at` columns. The SQL puts the source in a
  comment only. Adding those columns needs a migration, which is outside this change.
- The schema check reads the migration files, not the live database. It will not notice drift on the hosted table.
- The seed parser depends on the exact one-line object format in `truckCatalog.ts`. If that format changes,
  it fails loudly instead of diffing against nothing.
