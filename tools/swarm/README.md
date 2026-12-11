# Muse Ember swarm

A small stdlib-only Python runner. It splits a job into parts (one per file, or per chunk of a long file),
sends each part to **Muse Ember 1.1** through OpenRouter in parallel, and saves every answer to disk.
A human reviews the output before anything is committed.

## Model

- Id: `meta/muse-ember-1.1:free` (checked on the OpenRouter model list, pricing 0 / 0 per token).
- The paid `meta/muse-ember` is a different model (not 1.1). The runner refuses any non-free model unless `--allow-paid` is passed.
- Muse Ember is a reasoning model. Jobs set `reasoning_effort` (default `low`) and a `max_tokens` budget; without them the reply
  can be cut off inside the reasoning. A cut-off reply is saved with status `truncated`.
- Free-tier caveat: free OpenRouter routes can log prompts. Send only code you are happy to share with that provider. Never send `.env` files, keys or customer data.

## Run

```bash
python3 tools/swarm/swarm.py tools/swarm/jobs/payroll-csv-review.json --dry-run   # list the parts, no network
python3 tools/swarm/swarm.py tools/swarm/jobs/payroll-csv-review.json             # run on the free model
```

The API key is read only from `OPENROUTER_API_KEY`. The runner never prints it or writes it to disk.
If the variable is unset, it sends the placeholder `proxy-injected` and the sandbox proxy injects the real key.

Options: `--max-workers` (default 2, keep low on the free tier), `--max-calls` (default 20, the run refuses
if the job has more parts), `--timeout`, `--out`.

## Job file

```json
{
  "name": "payroll-csv-review",
  "instruction": "What each worker must do with its part.",
  "files": ["frontend/src/lib/payrollCsv.ts"],
  "exclude": [],
  "chunk_chars": 12000,
  "max_tokens": 6000,
  "reasoning_effort": "low"
}
```

Secret-like names (`.env*`, `*.pem`, `*.key`, `*secret*`, `*credential*`) are never sent. `node_modules`, `dist`, `.git` and `runs` are skipped.

## Output

`tools/swarm/runs/<name>-<UTC time>/` holds, per part, `<part>.md` (the answer) and `<part>.json`
(status, attempts, tokens, cost), plus `manifest.json` with the totals. `runs/` is git-ignored: copy only
reviewed material into the repo.

## Status values

| status | meaning |
|---|---|
| `ok` | answer received and finished normally |
| `truncated` | reply hit `max_tokens` (often during reasoning); raise the budget or lower the effort |
| `empty` | no content and no truncation |
| `error` | HTTP 4xx (no retry) or retries exhausted; see `error` |

Retries happen only on 429, 5xx and network errors (4 retries, 5 s to 60 s backoff).
