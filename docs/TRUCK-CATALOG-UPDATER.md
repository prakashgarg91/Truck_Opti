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

Optional extra columns: `code` (overrides the derived code), `name_hi`, `cost_per_km`, and the payload columns
below. Existing files with only the header above still work unchanged.

Payload columns (issue 65):

| Column | Meaning |
| --- | --- |
| `source_urls` | Pipe-separated list of every source cited for the payload, https only. If given, the first entry must equal `source_url`. |
| `payload_values_kg` | Pipe-separated, one value per entry in `source_urls`, in the same order. A blank piece means that source gives no value. |
| `source_group` | Optional, pipe-separated, one per source. Sources with the same group (for example one dealer group) count as ONE source. A blank piece means the URL is its own group. |
| `payload_source_hint` | Optional: `maker`, `corroborated`, `unverified` or `derived`. It must match the rule's result or the row is rejected. It is a check, not an override. |
| `gvw_kg`, `kerb_weight_kg` | Optional, both or neither. Used only to report a `derived` value (GVW minus kerb weight). |

- `payload_kg`: plain number in kg, 500 to 60000. No unit suffix ("2.5T" is rejected). It may be blank now, when
  the payload is decided by the sources instead.
- `cargo_*_m`: plain number in metres, 1 to 15. A value over 15 gets a hint that it is probably mm or ft.
- `source_url`: https only, no spaces. Must be the maker's own spec page for that model.
- `checked_on`: `YYYY-MM-DD`, the date you read the page.
- `code` defaults to `maker + model` slugged (`Eicher` + `14ft` gives `eicher_14ft`). Set `code` explicitly
  when the derived code differs from an existing row (for example `ashok_19ft`).
- Lines starting with `#` are comments.

Rule: if a value cannot be cited from the maker's page, leave the whole row out. The exception is the payload
only, and only as set out in the payload rule below.

## Payload rule (issue 65, owner decision)

The payload is decided by `resolvePayload()` in `update_catalog.mjs`. It is a pure function and is unit tested.

1. The maker's own page (`payload_kg`) wins. `payload_source` = `maker`. It is written.
2. If the maker gives no payload, accept a value only when at least TWO independent sources agree. Every value
   must sit within 5% of the smallest one. The stored value is the MEDIAN of the agreeing values.
   `payload_source` = `corroborated`. It is written. The SQL comment lists every source URL and value, and the
   date fetched (`checked_on`).
3. Sources in the same `source_group` count once. Dealer sheets from one dealer group are one source. Values
   inside one group must agree within 5% too, or the row is unverified.
4. A single source, or sources that disagree by more than 5%, gives `unverified`. The payload is NULL. The row is
   excluded from load-planning defaults and it is listed in the review section of the SQL.
5. GVW minus kerb weight gives `derived` when no source gives a value. The derived number is reported, never
   written as payload, and carries lower confidence. It is also NULL in the SQL. A derived value never promotes
   a single source into a payload.

Brochure PDFs and RTO/ARAI type-approval records are stronger sources than dealer sheets. The rule still needs two
independent sources. Pick the stronger ones as the sources you list.

Output for a NULL payload:

- `UNVERIFIED` or `DERIVED` comment on each affected row, and a `-- PAYLOAD REVIEW` list at the end of the SQL.
- A new model with NULL payload is written as a commented-out `INSERT`, under `-- HELD`. `public.trucks.capacity`
  is NOT NULL, so a live INSERT would fail and roll back the whole transaction. Review it, then either set a
  verified payload or have a migration make `capacity` nullable.
- A changed existing model with NULL payload is updated for its dimensions only. Its stored `capacity` is left
  unchanged.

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
  never touched. `capacity` is only in the SET when the payload is written (maker or corroborated).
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
- Load planning must filter out rows with a NULL `capacity` for the "excluded from defaults" rule to hold. This
  change only writes NULL. It does not touch the app or the database. Check the load-planning default query before
  the first unverified row is loaded.
- `public.trucks.capacity` is NOT NULL, so NULL payloads for new models stay commented out until a migration
  makes it nullable. That migration is outside this change.
