import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  HEADER,
  buildSql,
  checkLinks,
  diffCatalog,
  parseCsv,
  parseSeedCatalog,
  readModels,
  slugCode,
  trucksColumns,
  validateRow,
} from './update_catalog.mjs'

// Fixtures are invented test values, not truck specs. They exercise the code paths only.
const FIXTURE_URL = 'https://example.test/spec/alpha-9ft'
const goodCsv = [
  HEADER.join(','),
  'Alpha Motors,9ft,2500,2.74,1.70,1.65,https://example.test/spec/alpha-9ft,2026-12-01',
  '"Beta ""Heavy""",X 20,12000,6.10,2.20,2.10,https://example.test/spec/beta,2026-12-01',
].join('\n')

const seedTs = `
  { code: 'tata_ace', name: 'Tata Ace', nameHi: 'टाटा एस', lengthM: 2.2, widthM: 1.5, heightM: 1.2, payloadKg: 750, costPerKm: 12 },
  { code: 'eicher_14ft', name: 'Eicher 14ft', nameHi: 'आयशर 14 फुट', lengthM: 4.26, widthM: 1.8, heightM: 1.8, payloadKg: 4000, costPerKm: 22 },
`

test('parseCsv handles quotes, doubled quotes, CRLF and missing trailing newline', () => {
  const rows = parseCsv('a,"b,c","say ""hi"""\r\n1,2,3')
  assert.deepEqual(rows, [
    ['a', 'b,c', 'say "hi"'],
    ['1', '2', '3'],
  ])
  assert.throws(() => parseCsv('a,"unterminated'), /quoted/)
})

test('slugCode derives a stable lowercase code', () => {
  assert.equal(slugCode('Ashok Leyland', '19ft'), 'ashok_leyland_19ft')
  assert.equal(slugCode('Eicher', '14ft'), 'eicher_14ft')
  assert.equal(slugCode('BharatBenz', '1617R'), 'bharatbenz_1617r')
})

test('validateRow accepts a well-formed row', () => {
  const { entries, errors } = readModels(goodCsv)
  assert.deepEqual(errors, [])
  assert.equal(entries.length, 2)
  assert.equal(entries[0].code, 'alpha_motors_9ft')
  assert.equal(entries[0].name, 'Alpha Motors 9ft')
  assert.equal(entries[0].nameHi, 'Alpha Motors 9ft')
  assert.equal(entries[0].payloadKg, 2500)
  assert.equal(entries[0].lengthM, 2.74)
  assert.equal(entries[1].code, 'beta_heavy_x_20')
  assert.equal(entries[1].costPerKm, null)
})

test('validateRow rejects payload with a unit, out-of-range payload and bad dimensions', () => {
  const base = {
    maker: 'Alpha',
    model: '9ft',
    payload_kg: '2500',
    cargo_length_m: '2.74',
    cargo_width_m: '1.70',
    cargo_height_m: '1.65',
    source_url: FIXTURE_URL,
    checked_on: '2026-12-01',
  }
  assert.equal(validateRow({ ...base, payload_kg: '2.5T' }, 2).errors.length, 1)
  assert.match(validateRow({ ...base, payload_kg: '2.5T' }, 2).errors[0], /plain number in kg/)
  assert.match(validateRow({ ...base, payload_kg: '400' }, 2).errors[0], /outside 500-60000/)
  assert.match(validateRow({ ...base, payload_kg: '60001' }, 2).errors[0], /outside 500-60000/)
  // mm written into a metres column: the hint says so.
  const mm = validateRow({ ...base, cargo_length_m: '2740' }, 2).errors[0]
  assert.match(mm, /outside 1-15 m/)
  assert.match(mm, /mm or ft/)
  assert.match(validateRow({ ...base, cargo_width_m: '0.5' }, 2).errors[0], /outside 1-15/)
})

test('validateRow rejects non-https URLs, bad dates and bad codes', () => {
  const base = {
    maker: 'Alpha',
    model: '9ft',
    payload_kg: '2500',
    cargo_length_m: '2.74',
    cargo_width_m: '1.70',
    cargo_height_m: '1.65',
    source_url: FIXTURE_URL,
    checked_on: '2026-12-01',
  }
  assert.match(validateRow({ ...base, source_url: 'http://example.test/x' }, 2).errors[0], /https URL/)
  assert.match(validateRow({ ...base, source_url: 'not a url' }, 2).errors[0], /https URL/)
  assert.match(validateRow({ ...base, checked_on: '01/12/2026' }, 2).errors[0], /YYYY-MM-DD/)
  assert.match(validateRow({ ...base, code: "bad'code" }, 2).errors[0], /code must match/)
})

test('readModels rejects a wrong header, duplicate codes and empty input', () => {
  assert.match(readModels('maker,model\nA,B')?.errors[0], /missing/)
  assert.match(readModels('')?.errors[0], /empty/)
  const dup = [
    HEADER.join(','),
    'Alpha,9ft,2500,2.74,1.70,1.65,https://example.test/a,2026-12-01',
    'Alpha,9ft,2600,2.74,1.70,1.65,https://example.test/b,2026-12-01',
  ].join('\n')
  const { entries, errors } = readModels(dup)
  assert.equal(entries.length, 1)
  assert.match(errors[0], /already used on line 2/)
})

test('readModels skips comment lines and a header-only file yields no rows', () => {
  const { entries, errors } = readModels('# note\n' + HEADER.join(',') + '\n# another note\n')
  assert.deepEqual(errors, [])
  assert.deepEqual(entries, [])
})

test('parseSeedCatalog reads DB-shaped rows and fails loudly when the format changes', () => {
  const rows = parseSeedCatalog(seedTs)
  assert.equal(rows.length, 2)
  assert.deepEqual(rows[1], {
    code: 'eicher_14ft',
    name: 'Eicher 14ft',
    name_hi: 'आयशर 14 फुट',
    length: 4.26,
    width: 1.8,
    height: 1.8,
    capacity: 4000,
    cost_per_km: 22,
  })
  assert.throws(() => parseSeedCatalog('export const X = []'), /format changed/)
})

test('trucksColumns finds the columns the SQL needs in migration text', () => {
  const migration = `CREATE TABLE IF NOT EXISTS public.trucks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  name_hi TEXT NOT NULL,
  length DECIMAL(10,2) NOT NULL,
  width DECIMAL(10,2) NOT NULL,
  height DECIMAL(10,2) NOT NULL,
  capacity DECIMAL(10,2) NOT NULL,
  cost_per_km DECIMAL(10,2) NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);`
  const extra = 'ALTER TABLE public.trucks ADD COLUMN IF NOT EXISTS code TEXT;'
  const cols = trucksColumns([migration, extra])
  for (const c of ['id', 'name', 'name_hi', 'length', 'width', 'height', 'capacity', 'cost_per_km', 'code']) {
    assert.ok(cols.has(c), `missing ${c}`)
  }
})

test('diffCatalog sorts rows into added, changed, unchanged, blocked and orphans', () => {
  const { entries } = readModels(
    [
      HEADER.join(','),
      'Tata,Ace,750,2.2,1.5,1.2,https://example.test/ace,2026-12-01',
      'Tata,407,2500,4.0,1.8,1.8,https://example.test/407,2026-12-01',
      'Alpha,9ft,2500,2.74,1.70,1.65,https://example.test/a,2026-12-01',
      'Gamma,X,3000,3.0,1.8,1.8,https://example.test/g,2026-12-01',
    ].join('\n'),
  )
  const current = [
    { code: 'tata_ace', name: 'Tata Ace', name_hi: 'x', length: '2.2', width: '1.5', height: '1.2', capacity: '750', cost_per_km: '12' },
    { code: 'tata_407', name: 'Tata 407', name_hi: 'x', length: '4.00', width: '1.80', height: '1.90', capacity: '2500', cost_per_km: '18' },
    { code: 'old_model', name: 'Old', name_hi: 'x', length: '1', width: '1', height: '1', capacity: '1000', cost_per_km: '1' },
  ]
  const diff = diffCatalog(entries, current)
  assert.deepEqual(
    diff.unchanged.map((e) => e.code),
    ['tata_ace'],
  )
  assert.equal(diff.changed.length, 1)
  assert.equal(diff.changed[0].entry.code, 'tata_407')
  assert.deepEqual(diff.changed[0].fields, [{ field: 'height', from: 1.9, to: 1.8 }])
  assert.deepEqual(diff.added.map((e) => e.code), [])
  assert.deepEqual(diff.blocked.map((b) => b.entry.code), ['alpha_9ft', 'gamma_x'])
  assert.match(diff.blocked[0].reason, /cost_per_km/)
  assert.deepEqual(diff.orphans, ['old_model'])
})

test('diffCatalog adds a brand-new model when cost_per_km is supplied', () => {
  const { entries } = readModels(
    [
      HEADER.join(',') + ',cost_per_km',
      'Alpha,9ft,2500,2.74,1.70,1.65,https://example.test/a,2026-12-01,20',
    ].join('\n'),
  )
  const diff = diffCatalog(entries, [])
  assert.equal(diff.added.length, 1)
  assert.equal(diff.added[0].costPerKm, 20)
})

test('buildSql writes a transaction with a source comment per model and escapes quotes', () => {
  const { entries } = readModels(
    [
      HEADER.join(',') + ',cost_per_km',
      '"Beta ""Heavy""",X 20,12000,6.10,2.20,2.10,https://example.test/beta,2026-12-01,45',
      'Tata,407,2600,4.0,1.8,1.8,https://example.test/407,2026-12-01,18',
    ].join('\n'),
  )
  const current = [
    { code: 'tata_407', name: 'Tata 407', name_hi: 'x', length: '4', width: '1.8', height: '1.8', capacity: '2500', cost_per_km: '18' },
  ]
  const sql = buildSql({
    diff: diffCatalog(entries, current),
    date: '2026-12-04',
    csvLabel: 'scripts/trucks/models.csv',
    baselineLabel: 'test',
  })
  assert.match(sql, /^-- Truck catalog update/m)
  assert.match(sql, /^BEGIN;$/m)
  assert.match(sql, /^COMMIT;$/m)
  assert.match(sql, /-- ADD Beta "Heavy" X 20 \(cited: https:\/\/example\.test\/beta, checked 2026-12-01\)/)
  assert.match(sql, /VALUES \('beta_heavy_x_20', 'Beta "Heavy" X 20', 'Beta "Heavy" X 20', 6\.1, 2\.2, 2\.1, 12000, 45\);/)
  assert.match(sql, /-- UPDATE Tata 407: capacity 2500 -> 2600/)
  assert.match(sql, /UPDATE public\.trucks SET length = 4, width = 1\.8, height = 1\.8, capacity = 2600, updated_at = NOW\(\) WHERE code = 'tata_407';/)
  assert.doesNotMatch(sql, /DELETE|DROP/i)
})

test('buildSql with no changes writes no statements and says so', () => {
  const sql = buildSql({
    diff: { added: [], changed: [], unchanged: [], blocked: [], orphans: [] },
    date: '2026-12-04',
    csvLabel: 'x',
    baselineLabel: 'y',
  })
  assert.match(sql, /No statements/)
  assert.doesNotMatch(sql, /BEGIN;/)
})

test('checkLinks flags non-200 pages and falls back to GET when HEAD is refused', async () => {
  const calls = []
  const fake = async (url, opts) => {
    calls.push(`${opts.method} ${url}`)
    if (url.endsWith('/ok')) return { status: 200, body: null }
    if (url.endsWith('/gone')) return { status: 404, body: null }
    if (url.endsWith('/nohead')) return opts.method === 'HEAD' ? { status: 405, body: null } : { status: 200, body: null }
    throw Object.assign(new Error('fetch failed'), { cause: { code: 'ENOTFOUND' } })
  }
  const results = await checkLinks(
    ['https://example.test/ok', 'https://example.test/gone', 'https://example.test/nohead', 'https://example.test/dns'],
    fake,
  )
  assert.deepEqual(
    results.map((r) => [r.status, r.ok]),
    [
      [200, true],
      [404, false],
      [200, true],
      [null, false],
    ],
  )
  assert.equal(results[3].error, 'ENOTFOUND')
  assert.ok(calls.includes('GET https://example.test/nohead'))
})

test('HEADER order is the contract from issue 65', () => {
  assert.deepEqual(HEADER, [
    'maker',
    'model',
    'payload_kg',
    'cargo_length_m',
    'cargo_width_m',
    'cargo_height_m',
    'source_url',
    'checked_on',
  ])
})
