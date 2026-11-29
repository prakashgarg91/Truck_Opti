#!/usr/bin/env node
/**
 * End-to-end test of scripts/prod/backup_db.mjs + scripts/prod/restore_db.mjs on two
 * embedded PostgreSQL servers (no Docker). Backs a seeded database up, restores it into a
 * second instance, and asserts every row survives byte-for-byte. Also asserts the two
 * safety refusals: a tampered backup file and a non-empty restore target.
 *
 * Usage:
 *   node --test scripts/prod/backup_restore.test.mjs
 *   RACE_MODULES=D:/tmp/pgrace node --test scripts/prod/backup_restore.test.mjs
 *
 * Skips (with a clear message) when the embedded Postgres module is unavailable: it lives
 * outside the repository in RACE_MODULES (default D:/tmp/pgrace) - run
 * `npm i embedded-postgres pg` in that folder to enable this test.
 */
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync, gzipSync } from 'node:zlib'
import { after, before, describe, test } from 'node:test'

const here = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(here, '..', '..')
const MODULES = process.env.RACE_MODULES ?? 'D:/tmp/pgrace'
const MODULES_OK =
  existsSync(join(MODULES, 'node_modules', 'embedded-postgres')) && existsSync(join(MODULES, 'node_modules', 'pg'))
const BACKUP = join(here, 'backup_db.mjs')
const RESTORE = join(here, 'restore_db.mjs')

if (!MODULES_OK) {
  console.log(
    `SKIP: this test needs embedded-postgres + pg in ${MODULES}/node_modules. Run: npm i embedded-postgres pg (in ${MODULES}) or set RACE_MODULES to a folder that has them.`
  )
}
const suite = MODULES_OK ? describe : describe.skip

/** Small schema exercising jsonb, uuid, timestamptz, numeric, arrays, bytea and a foreign key. */
const DDL = `
CREATE TABLE public.bk_parents (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  meta jsonb NOT NULL DEFAULT '{}',
  tags text[],
  price numeric(12,2),
  big_ref bigint,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.bk_children (
  id bigserial PRIMARY KEY,
  parent_id uuid NOT NULL REFERENCES public.bk_parents(id),
  note text,
  amount numeric(10,2),
  payload jsonb,
  nums integer[],
  happened_on date,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.bk_solo (
  k text PRIMARY KEY,
  v jsonb,
  blob bytea
);`

const P1 = '11111111-1111-4111-8111-111111111111'
const P2 = '22222222-2222-4222-8222-222222222222'
const BLOB1 = Buffer.from('binary \u0000 bytes \u00e9 \u20b9')

suite('backup_db + restore_db on two embedded PostgreSQL servers', () => {
  let src
  let dst
  let outRoot
  let outRoot2
  let backupDir
  let manifest

  const run = (script, cliArgs, env) =>
    spawnSync(process.execPath, [script, ...cliArgs], {
      env: { ...process.env, ...env },
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
    })
  const connString = (server) => {
    const p = server.client.connectionParameters
    return `postgresql://${p.user}:${p.password}@${p.host}:${p.port}/${p.database}`
  }
  const lines = (file) => gunzipSync(readFileSync(file)).toString('utf8').split('\n').filter(Boolean).sort()

  before(async () => {
    const { startThrowaway } = await import('./_pgserver.mjs')
    src = await startThrowaway('bksrc')
    dst = await startThrowaway('bkdst')
    // The restore target gets the SAME schema by hand, standing in for `supabase db push`.
    for (const s of [src, dst]) await s.client.query(DDL)

    const q = (sql, params) => src.client.query(sql, params)
    await q(`INSERT INTO public.bk_parents (id, name, meta, tags, price, big_ref, created_at) VALUES
      ('${P1}', 'Acme ₹ Freight é 🚚', '{"tier":"gold","limits":{"trucks":12}}', ARRAY['a','b'], 123456789.05, '9007199254740993', '2026-02-03T04:05:06.123456+00:00'::timestamptz),
      ('${P2}', 'Plain', '{}', NULL, NULL, NULL, '2026-01-01T00:00:00+05:30'::timestamptz),
      ('33333333-3333-4333-8333-333333333333', 'Empty tags', '{"nested":{"deep":[1,2,{"x":null}]},"unicode":"₹₹"}', ARRAY[]::text[], -0.01, 1, now())`)
    await q(`INSERT INTO public.bk_children (parent_id, note, amount, payload, nums, happened_on, at) VALUES
      ('${P1}', 'first', 10.50, '{"ok":true}', ARRAY[1,2,3], '2026-03-04', '2026-03-04T05:06:07.000001+00:00'::timestamptz),
      ('${P1}', 'second', NULL, NULL, NULL, NULL, '2026-03-04T05:06:07.999999+00:00'::timestamptz),
      ('${P1}', 'mixed-nulls', -0.01, '{"arr":[null,false,""]}', ARRAY[]::integer[], '2024-02-29', now()),
      ('${P2}', 'other parent', 99999999.99, '{"deep":{"a":[1,{"b":null}]}}', ARRAY[7], NULL, now())`)
    await q(
      `INSERT INTO public.bk_solo (k, v, blob) VALUES ('k1', '{"a":[1,"two",{"three":3.5}]}'::jsonb, $1), ('k2', NULL, NULL), ('k3', '"scalar string"'::jsonb, NULL)`,
      [BLOB1]
    )
    await q(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
      ('44444444-4444-4444-8444-444444444444', 'owner@example.com', '{"role":"admin"}'),
      ('55555555-5555-4555-8555-555555555555', 'other@example.com', '{}')`)
    await q(`INSERT INTO storage.buckets (id, name, public) VALUES ('bkdocs', 'backup-test-docs', true)`)

    outRoot = mkdtempSync(join(tmpdir(), 'truckopti-backup-test-'))
    const r = run(BACKUP, ['--out', outRoot], { BACKUP_DB_URL: connString(src) })
    assert.equal(r.status, 0, `backup failed:\n${r.stdout}\n${r.stderr}`)
    const created = readdirSync(outRoot)
    assert.equal(created.length, 1, `expected exactly one timestamp folder, saw ${created.join(', ')}`)
    backupDir = join(outRoot, created[0])
    manifest = JSON.parse(readFileSync(join(backupDir, 'manifest.json'), 'utf8'))
  })

  after(async () => {
    if (src) await src.stop()
    if (dst) await dst.stop()
    for (const d of [outRoot, outRoot2]) if (d) rmSync(d, { recursive: true, force: true })
  })

  test('backup writes a manifest and one ndjson.gz per table, with counts and hashes', () => {
    const names = manifest.tables.map((t) => `${t.schema}.${t.table}`).sort()
    // auth.identities does not exist in the bootstrap schema and is recorded as skipped.
    assert.deepEqual(names, ['auth.users', 'public.bk_children', 'public.bk_parents', 'public.bk_solo', 'storage.buckets', 'storage.objects'])
    const rows = Object.fromEntries(manifest.tables.map((t) => [`${t.schema}.${t.table}`, t.rows]))
    assert.deepEqual(rows, { 'auth.users': 2, 'public.bk_children': 4, 'public.bk_parents': 3, 'public.bk_solo': 3, 'storage.buckets': 1, 'storage.objects': 0 })
    assert.ok(manifest.tables.every((t) => /^[0-9a-f]{64}$/.test(t.sha256)), 'sha256 missing')
    assert.ok(manifest.tables.every((t) => existsSync(join(backupDir, t.file))), 'file missing')
    assert.ok(manifest.tables.every((t) => t.columns.length > 0), 'columns missing')
    assert.ok(manifest.skipped.some((s) => s.table === 'auth.identities'), 'auth.identities should be listed as skipped')
  })

  test('restore into the second instance loads every table and PASSes the manifest counts', () => {
    const r = run(RESTORE, ['--from', backupDir, '--target-url-env', 'RESTORE_DB_URL'], { RESTORE_DB_URL: connString(dst) })
    assert.equal(r.status, 0, `restore failed:\n${r.stdout}\n${r.stderr}`)
    for (const t of manifest.tables) {
      assert.match(r.stdout, new RegExp(`PASS ${t.schema}\\.${t.table} ${t.rows}/${t.rows}`), `PASS line missing for ${t.schema}.${t.table}`)
    }
  })

  test('restored rows are byte-identical per table (second backup of the target)', async () => {
    // µs timestamps, numeric text, the > 2^53 bigint and the bytea marker must all survive.
    const at = (await dst.client.query(`SELECT (at AT TIME ZONE 'UTC')::text AS t FROM public.bk_children WHERE note = 'second'`)).rows[0].t
    assert.equal(at, '2026-03-04 05:06:07.999999')
    const big = (await dst.client.query(`SELECT big_ref::text AS b FROM public.bk_parents WHERE id = '${P1}'`)).rows[0].b
    assert.equal(big, '9007199254740993')
    const blob = (await dst.client.query(`SELECT blob FROM public.bk_solo WHERE k = 'k1'`)).rows[0].blob
    assert.deepStrictEqual(blob, BLOB1)

    outRoot2 = mkdtempSync(join(tmpdir(), 'truckopti-backup-test2-'))
    const r = run(BACKUP, ['--out', outRoot2], { BACKUP_DB_URL: connString(dst) })
    assert.equal(r.status, 0, `second backup failed:\n${r.stdout}\n${r.stderr}`)
    const backup2Dir = join(outRoot2, readdirSync(outRoot2)[0])
    for (const t of manifest.tables) {
      assert.deepEqual(lines(join(backup2Dir, t.file)), lines(join(backupDir, t.file)), `row content differs for ${t.schema}.${t.table}`)
    }
  })

  test('a non-empty target is refused', () => {
    const r = run(RESTORE, ['--from', backupDir, '--target-url-env', 'RESTORE_DB_URL'], { RESTORE_DB_URL: connString(dst) })
    assert.notEqual(r.status, 0, 'restore into a non-empty target must exit non-zero')
    assert.match(`${r.stdout}\n${r.stderr}`, /not empty/, 'refusal message missing')
  })

  test('a tampered backup file is rejected by the manifest hash check', () => {
    const victim = manifest.tables.find((t) => `${t.schema}.${t.table}` === 'public.bk_parents')
    const file = join(backupDir, victim.file)
    const original = gunzipSync(readFileSync(file)).toString('utf8')
    assert.match(original, /Acme/, 'fixture row must contain the tamper marker')
    writeFileSync(file, gzipSync(original.replace('Acme', 'Acne')))
    const r = run(RESTORE, ['--from', backupDir, '--target-url-env', 'RESTORE_DB_URL'], { RESTORE_DB_URL: connString(dst) })
    assert.notEqual(r.status, 0, 'a tampered backup must exit non-zero')
    assert.match(`${r.stdout}\n${r.stderr}`, /sha256 mismatch/, 'hash mismatch message missing')
  })

  test('backup refuses to write inside the repository folder', () => {
    const inside = join(REPO_ROOT, 'backups')
    const r = run(BACKUP, ['--out', inside], { BACKUP_DB_URL: connString(src) })
    assert.notEqual(r.status, 0, 'backup into the repository must exit non-zero')
    assert.match(`${r.stdout}\n${r.stderr}`, /inside the repository/, 'refusal message missing')
    assert.ok(!existsSync(inside), 'nothing must be created inside the repository')
  })
})
