#!/usr/bin/env python3
"""Muse Ember swarm: split a job into parts, run each part through Muse Ember 1.1 on OpenRouter,
and save every result to files.

Usage:
  python3 tools/swarm/swarm.py tools/swarm/jobs/<job>.json            # real run (free model)
  python3 tools/swarm/swarm.py tools/swarm/jobs/<job>.json --dry-run  # build parts, no network

Job file (JSON):
  {
    "name": "short-slug",
    "instruction": "What each worker must do with its part.",
    "files": ["backend/**/*.py"],       # globs relative to the repo root
    "exclude": ["**/test_*.py"],        # optional extra globs to skip
    "chunk_chars": 12000,               # max source characters per part (long files are split)
    "max_tokens": 3000                  # reply budget per part (the model reasons first, so keep it high)
  }

Safety rules (enforced in code):
  - Default model is the FREE route "meta/muse-ember-1.1:free". Any other model needs --allow-paid.
  - The API key is read only from the OPENROUTER_API_KEY environment variable. It is never printed,
    logged or written to disk. If the variable is unset, the placeholder "proxy-injected" is sent and the
    sandbox proxy injects the real key.
  - Secret-looking files (.env*, *.pem, *.key, ...) are never sent.
  - --max-calls caps how many requests one run may make. The run stops before sending if the job has more parts.
  - Retries only on rate limits, 5xx and network errors, with backoff. Nothing is retried on 4xx.

Output: runs/<name>-<UTC time>/ holding one <part>.md (the model's answer) and <part>.json (metadata)
per part, plus manifest.json with the totals. Runs are git-ignored; review them before committing anything.
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import datetime as dt
import fnmatch
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SWARM_DIR = Path(__file__).resolve().parent
API_URL = "https://openrouter.ai/api/v1/chat/completions"
FREE_MODEL = "meta/muse-ember-1.1:free"
PLACEHOLDER_KEY = "proxy-injected"
RETRY_WAITS = [5, 15, 30, 60]          # seconds before retry 1..4
RETRY_STATUS = {429, 500, 502, 503, 504}
SKIP_DIR_PARTS = {".git", "node_modules", "dist", "build", "__pycache__", ".venv", "runs"}
DENY_NAME_PATTERNS = [".env*", "*.pem", "*.key", "*.p12", "*.keystore", "id_rsa*", "*secret*", "*credential*"]
MAX_FILE_BYTES = 400_000
JOB_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,60}$")

SYSTEM_PROMPT = (
    "You are one worker in a swarm that reviews part of the TruckOpti codebase (an Indian road-transport "
    "web app). You see only the part you are given. Be specific: cite the file path and line numbers from the "
    "text. Do not invent code, files or behaviour that is not in the input. If the part has nothing to report, "
    "say so in one line."
)


class SwarmError(Exception):
    def __init__(self, message: str, attempts: int = 0):
        super().__init__(message)
        self.attempts = attempts


def die(message: str, code: int = 2) -> None:
    print(f"swarm: {message}", file=sys.stderr)
    sys.exit(code)


def load_job(path: Path) -> dict:
    try:
        job = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        die(f"cannot read job file {path}: {exc}")
    for key in ("name", "instruction", "files"):
        if key not in job:
            die(f"job file is missing '{key}'")
    if not JOB_NAME_RE.match(job["name"]):
        die("job 'name' must be lowercase letters, digits and dashes (2-61 chars)")
    job.setdefault("exclude", [])
    job.setdefault("chunk_chars", 12000)
    job.setdefault("max_tokens", 3000)
    job.setdefault("reasoning_effort", "low")  # Muse Ember reasons before answering; "low" keeps the reply inside the budget
    if job["reasoning_effort"] not in {"minimal", "low", "medium", "high"}:
        die("job 'reasoning_effort' must be one of minimal, low, medium, high")
    return job


def is_denied(path: Path) -> bool:
    return any(fnmatch.fnmatch(path.name.lower(), pat) for pat in DENY_NAME_PATTERNS)


def collect_files(job: dict) -> tuple[list[Path], list[str]]:
    files: list[Path] = []
    skipped: list[str] = []
    seen: set[str] = set()
    for pattern in job["files"]:
        for path in sorted(REPO_ROOT.glob(pattern)):
            if not path.is_file():
                continue
            rel = path.relative_to(REPO_ROOT).as_posix()
            if rel in seen:
                continue
            seen.add(rel)
            if any(part in SKIP_DIR_PARTS for part in path.relative_to(REPO_ROOT).parts):
                continue
            if any(fnmatch.fnmatch(rel, glob) for glob in job["exclude"]):
                skipped.append(f"{rel} (excluded)")
                continue
            if is_denied(path):
                skipped.append(f"{rel} (secret-like name)")
                continue
            if path.stat().st_size > MAX_FILE_BYTES:
                skipped.append(f"{rel} (over {MAX_FILE_BYTES} bytes)")
                continue
            files.append(path)
    return files, skipped


def read_text(path: Path) -> str | None:
    try:
        return path.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        return None


def chunk_text(text: str, limit: int) -> list[str]:
    chunks: list[str] = []
    current: list[str] = []
    size = 0
    for line in text.splitlines(keepends=True):
        if current and size + len(line) > limit:
            chunks.append("".join(current))
            current, size = [], 0
        current.append(line)
        size += len(line)
    if current:
        chunks.append("".join(current))
    return chunks or [""]


def slug(text: str) -> str:
    return re.sub(r"[^A-Za-z0-9]+", "-", text).strip("-").lower()[:80]


def build_parts(job: dict, files: list[Path]) -> tuple[list[dict], list[str]]:
    parts: list[dict] = []
    unreadable: list[str] = []
    for path in files:
        rel = path.relative_to(REPO_ROOT).as_posix()
        text = read_text(path)
        if text is None:
            unreadable.append(f"{rel} (not UTF-8 text)")
            continue
        chunks = chunk_text(text, int(job["chunk_chars"]))
        for index, chunk in enumerate(chunks, start=1):
            part_id = f"{len(parts) + 1:04d}-{slug(rel)}-c{index}of{len(chunks)}"
            parts.append({"id": part_id, "path": rel, "chunk": index, "chunks": len(chunks), "text": chunk})
    return parts, unreadable


def build_messages(job: dict, part: dict) -> list[dict]:
    user = (
        f"Task: {job['instruction']}\n\n"
        f"File: {part['path']} (part {part['chunk']} of {part['chunks']})\n\n"
        f"```\n{part['text']}\n```"
    )
    return [{"role": "system", "content": SYSTEM_PROMPT}, {"role": "user", "content": user}]


def call_with_retries(payload: dict, key: str, timeout: int) -> tuple[dict, int]:
    attempts = 0
    last_error = "no attempt made"
    for wait in [0, *RETRY_WAITS]:
        if wait:
            time.sleep(wait)
        attempts += 1
        request = urllib.request.Request(
            API_URL,
            data=json.dumps(payload).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {key}",
                "X-Title": "TruckOpti swarm",
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                return json.loads(response.read().decode("utf-8")), attempts
        except urllib.error.HTTPError as exc:
            body = exc.read().decode("utf-8", errors="replace")[:300].replace(key, "***")
            last_error = f"HTTP {exc.code}: {body}"
            if exc.code in RETRY_STATUS:
                continue
            raise SwarmError(last_error, attempts) from None
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            last_error = f"network error: {exc}".replace(key, "***")
            continue
    raise SwarmError(last_error, attempts)


def run_part(job: dict, part: dict, model: str, key: str, timeout: int) -> dict:
    payload = {
        "model": model,
        "messages": build_messages(job, part),
        "max_tokens": int(job["max_tokens"]),
        "temperature": 0.2,
        "reasoning": {"effort": job["reasoning_effort"]},
    }
    started = time.time()
    record = {"id": part["id"], "path": part["path"], "chunk": part["chunk"], "chunks": part["chunks"],
              "model": model, "attempts": 0}
    try:
        data, attempts = call_with_retries(payload, key, timeout)
        record["attempts"] = attempts
        choice = (data.get("choices") or [{}])[0]
        message = choice.get("message") or {}
        content = message.get("content")
        usage = data.get("usage") or {}
        record.update({
            "finish_reason": choice.get("finish_reason"),
            "served_model": data.get("model"),
            "prompt_tokens": usage.get("prompt_tokens"),
            "completion_tokens": usage.get("completion_tokens"),
            "reasoning_tokens": (usage.get("completion_tokens_details") or {}).get("reasoning_tokens"),
            "cost_usd": usage.get("cost"),
        })
        if choice.get("finish_reason") == "length":
            # Reasoning models can spend the whole budget before answering: flag it, never pass it on silently.
            record["status"] = "truncated"
            record["content"] = content or ""
        elif not content:
            record["status"] = "empty"
            record["content"] = ""
        else:
            record["status"] = "ok"
            record["content"] = content
    except SwarmError as exc:
        record.update({"status": "error", "error": str(exc), "attempts": exc.attempts, "content": ""})
    record["seconds"] = round(time.time() - started, 1)
    return record


def write_result(out_dir: Path, record: dict) -> None:
    content = record.pop("content", "")
    (out_dir / f"{record['id']}.md").write_text(
        f"# {record['path']} (part {record['chunk']} of {record['chunks']})\n\n{content}\n",
        encoding="utf-8",
    )
    (out_dir / f"{record['id']}.json").write_text(json.dumps(record, indent=2), encoding="utf-8")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run a job through the Muse Ember 1.1 swarm.")
    parser.add_argument("job", type=Path, help="path to a job JSON file")
    parser.add_argument("--model", default=FREE_MODEL, help=f"OpenRouter model id (default {FREE_MODEL})")
    parser.add_argument("--allow-paid", action="store_true", help="permit a non-free model (costs money)")
    parser.add_argument("--max-workers", type=int, default=2, help="parallel requests (free tier: keep low)")
    parser.add_argument("--max-calls", type=int, default=20, help="refuse to run if the job has more parts")
    parser.add_argument("--timeout", type=int, default=180, help="seconds per HTTP request")
    parser.add_argument("--dry-run", action="store_true", help="build the parts and print them; no network")
    parser.add_argument("--out", type=Path, default=None, help="output folder (default runs/<name>-<UTC time>)")
    args = parser.parse_args(argv)

    if args.model != FREE_MODEL and not args.allow_paid:
        die(f"model '{args.model}' is not the free route; pass --allow-paid only after the owner approves the cost")

    job_path = args.job if args.job.is_absolute() else (Path.cwd() / args.job)
    job = load_job(job_path)
    files, skipped = collect_files(job)
    parts, unreadable = build_parts(job, files)
    skipped += unreadable
    est_tokens = sum(len(p["text"]) + len(job["instruction"]) for p in parts) // 4

    print(f"job: {job['name']} | model: {args.model} | files: {len(files)} | parts: {len(parts)} "
          f"| est. input tokens: ~{est_tokens} | skipped: {len(skipped)}")
    for item in skipped:
        print(f"  skipped: {item}")

    if args.dry_run:
        for part in parts:
            print(f"  {part['id']}  ({len(part['text'])} chars)")
        return 0

    if not parts:
        die("no parts to run")
    if len(parts) > args.max_calls:
        die(f"{len(parts)} parts exceeds --max-calls {args.max_calls}; raise it or narrow the job's globs")

    key = os.environ.get("OPENROUTER_API_KEY") or PLACEHOLDER_KEY
    stamp = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    out_dir = args.out or (SWARM_DIR / "runs" / f"{job['name']}-{stamp}")
    out_dir.mkdir(parents=True, exist_ok=True)

    records: list[dict] = []
    with cf.ThreadPoolExecutor(max_workers=max(1, args.max_workers)) as pool:
        futures = {pool.submit(run_part, job, part, args.model, key, args.timeout): part for part in parts}
        for future in cf.as_completed(futures):
            record = future.result()
            write_result(out_dir, record)
            records.append(record)
            print(f"  {record['status']:9} {record['id']}  attempts={record['attempts']}")

    counts: dict[str, int] = {}
    for record in records:
        counts[record["status"]] = counts.get(record["status"], 0) + 1
    total_cost = sum(float(r.get("cost_usd") or 0) for r in records)
    manifest = {
        "job": job["name"],
        "model": args.model,
        "started_utc": stamp,
        "parts": len(parts),
        "status_counts": counts,
        "total_cost_usd": total_cost,
        "skipped": skipped,
        "out_dir": str(out_dir),
    }
    (out_dir / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(f"done: {counts} | cost: ${total_cost:.6f} | output: {out_dir}")
    return 0 if counts.get("error", 0) == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
