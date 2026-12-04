#!/usr/bin/env node
/**
 * #70 proof-of-delivery photos: up to 3 private photos per consignment — PGlite battery.
 *
 * LEVEL: SQL-level proof on a REAL PostgreSQL engine (PGlite WASM). It replays the full supabase/migrations
 * chain (including 20261208040000_consignment_pod_photos.sql) and acts the way PostgREST and the Storage API do:
 * `SET ROLE authenticated` / `SET ROLE anon` with `request.jwt.claims`. Storage is the bootstrap's simplified
 * storage.objects (no metadata column, no signing); signed URLs are a Storage API concern and are not tested here.
 *
 * Contract under test:
 *   - Bucket 'consignment-pod' is private, 5 MiB, JPEG / PNG / WebP only.
 *   - storage.objects: dispatcher, fleet manager and finance may upload (INSERT) and read (SELECT) objects under their
 *     own operational agency and one of its consignments; viewer, other agencies and anon see or write nothing; no
 *     client may UPDATE or DELETE a photo object.
 *   - storage upload refused once a consignment already has 3 registered photos.
 *   - agency_consignment_pod_photo_register: scope, subscription and operational guards; path must be
 *     {agency}/{consignment}/{uuid}.{ext} for the caller; content type must match the extension; size 1..5 MiB;
 *     the object must exist; a 4th photo is refused (too_many_photos); idempotent by path (replay); a path bound
 *     to another consignment is refused (path_in_use); cross-agency consignments are not_found.
 *   - agency_consignment_pod_photo_list: dispatcher, fleet manager, finance; viewer refused; other agencies get
 *     not_found; metadata only.
 *   - Append-only metadata: UPDATE and DELETE refused for everyone; no client INSERT grant; the 4th-row trigger
 *     backstop refuses a direct insert.
 *   - Public tracking output never carries a photo path or photo metadata.
 *
 * Evidence class: local DB only (PGlite, single session). No hosted Storage or PostgREST behaviour.
 *
 * Usage:  node scripts/consignment_pod_photos.db.test.mjs   (from the repo root)
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BOOTSTRAP } from './_pgliteBootstrap.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(here, '..')
const PGLITE_BASE = join(REPO_ROOT, 'frontend', 'node_modules', '@electric-sql', 'pglite')
const MIGRATIONS_DIR = join(REPO_ROOT, 'supabase', 'migrations')
const BUCKET = 'consignment-pod'
const MAX_BYTES = 5242880

if (!existsSync(PGLITE_BASE)) {
  console.error('FAIL: PGlite not found at ' + PGLITE_BASE + ' — run `npm ci` in frontend/ first.')
  process.exit(1)
}

const { PGlite } = await import(pathToFileURL(join(PGLITE_BASE, 'dist', 'index.js')).href)
const { uuid_ossp } = await import(pathToFileURL(join(PGLITE_BASE, 'dist', 'contrib', 'uuid_ossp.js')).href)

const db = await PGlite.create({ extensions: { uuid_ossp } })
const results = []

function record(name, pass, detail = '') {
  results.push({ name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}

function expect(cond, message) {
  if (!cond) throw new Error(message)
}

function firstLine(error) {
  const raw = error && error.message ? error.message : String(error)
  return raw.split('\n')[0].trim()
}

async function testCase(name, fn) {
  try {
    await fn()
    record(name, true)
  } catch (error) {
    record(name, false, firstLine(error))
  } finally {
    await db.exec('RESET ROLE')
  }
}

async function expectRaises(promise, expected) {
  try {
    await promise
  } catch (error) {
    const message = firstLine(error)
    expect(message.includes(expected), `expected error containing "${expected}", got: ${JSON.stringify(message)}`)
    return
  }
  throw new Error(`expected the call to raise "${expected}", but it succeeded`)
}

let seq = 0
let nonce = 0
const uid = () => `00000000-0000-4000-9000-${String(++seq).padStart(12, '0')}`
const nx = (prefix) => `${prefix}-${++nonce}`

async function actAs(sub) {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, [
    sub ? JSON.stringify({ sub, role: 'authenticated' }) : '{}',
  ])
  await db.exec('SET ROLE authenticated')
}

async function actAsService() {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', '{}', false)`)
}

/** Runs one statement as the authenticated role for userId, then returns to superuser. */
async function asUser(userId, sql, params = []) {
  await actAs(userId)
  try {
    return await db.query(sql, params)
  } finally {
    await actAsService()
  }
}

/** Runs one statement as the anon role (no claims), then returns to superuser. */
async function asAnon(sql, params = []) {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claims', '{}', false)`)
  await db.exec('SET ROLE anon')
  try {
    return await db.query(sql, params)
  } finally {
    await actAsService()
  }
}

/** Superuser statement (service-role equivalent). */
async function su(sql, params = []) {
  await actAsService()
  return db.query(sql, params)
}

async function suOne(sql, params = []) {
  return (await su(sql, params)).rows[0]
}

async function createUser(tag) {
  const id = uid()
  const email = `${tag}-${seq}@example.com`
  await su(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, '{}'::jsonb)`, [id, email])
  await su(`INSERT INTO public.users (id, email) VALUES ($1, $2)`, [id, email])
  return id
}

async function createAgency(ownerId, tag) {
  const id = uid()
  await su(
    `INSERT INTO public.transport_agencies (id, user_id, company_name, city, status, gstin, pan_number)
     VALUES ($1, $2, $3, 'Delhi', 'approved', $4, $5)`,
    [id, ownerId, `${tag} Transport Pvt Ltd`, `07ABCDE${1000 + seq}A1Z5`, `ABCDE${4000 + seq}Q`]
  )
  return id
}

async function seedStaff(agencyId, tag, scope) {
  const userId = await createUser(tag)
  await su(`INSERT INTO public.agency_memberships (id, agency_id, user_id, scope, status) VALUES ($1, $2, $3, $4, 'active')`, [
    uid(),
    agencyId,
    userId,
    scope,
  ])
  return userId
}

async function seedAgreement(agencyId, clientName) {
  const id = uid()
  await su(
    `INSERT INTO public.agency_client_agreements (id, agency_id, client_name, status, idempotency_key)
     VALUES ($1, $2, $3, 'active', $4)`,
    [id, agencyId, clientName, nx('seed-agr')]
  )
  return id
}

async function seedSite(agencyId, agreementId, siteKind, label) {
  const id = uid()
  await su(
    `INSERT INTO public.agency_client_sites
       (id, agency_id, agreement_id, site_kind, label, address_line, city, state, pincode, status, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, '1 Test Road', 'Pune', 'Maharashtra', '411001', 'active', $6)`,
    [id, agencyId, agreementId, siteKind, label, nx('seed-site')]
  )
  return id
}

/** One batch and one draft order with two lines on the given site (superuser seed). */
async function seedOrder(agencyId, agreementId, siteId) {
  const batchId = uid()
  const orderId = uid()
  await su(
    `INSERT INTO public.agency_order_batches (id, agency_id, agreement_id, file_hash, row_count, created_by, idempotency_key)
     VALUES ($1, $2, $3, $4, 2, NULL, $5)`,
    [batchId, agencyId, agreementId, nx('seed-hash'), nx('seed-batch-key')]
  )
  await su(
    `INSERT INTO public.agency_orders (id, agency_id, agreement_id, batch_id, client_order_ref, status, version)
     VALUES ($1, $2, $3, $4, $5, 'draft', 1)`,
    [orderId, agencyId, agreementId, batchId, nx('seed-ref')]
  )
  for (const lineNo of [1, 2]) {
    await su(
      `INSERT INTO public.agency_order_lines
         (id, agency_id, order_id, line_no, sku, quantity, unit, pickup_site_id, drop_site_id)
       VALUES ($1, $2, $3, $4, 'SKU-SEED', 5, 'kg', $5, $5)`,
      [uid(), agencyId, orderId, lineNo, siteId]
    )
  }
  return orderId
}

const CREATE = `SELECT public.agency_consignment_create($1::uuid, $2::text) AS r`
const REGISTER = `SELECT public.agency_consignment_pod_photo_register($1::uuid, $2::text, $3::text, $4::bigint) AS r`
const LIST = `SELECT public.agency_consignment_pod_photo_list($1::uuid) AS r`

const rpc = async (userId, sql, params) => (await asUser(userId, sql, params)).rows[0].r

const TYPE_FOR = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }

/** A consignment on a fresh order, created by the dispatcher. */
async function newConsignment(userId, agencyId, agreementId, siteId) {
  const order = await seedOrder(agencyId, agreementId, siteId)
  const c = await rpc(userId, CREATE, [order, nx('k-create')])
  expect(c.ok === true, `create ${JSON.stringify(c)}`)
  return { order, id: c.consignment_id }
}

/** Uploads an object as the given user, the way the Storage API does (an INSERT into storage.objects). */
async function uploadAs(userId, agencyId, consignmentId, ext = 'jpg') {
  const path = `${agencyId}/${consignmentId}/${uid()}.${ext}`
  await asUser(userId, `INSERT INTO storage.objects (bucket_id, name, owner) VALUES ($1, $2, $3)`, [BUCKET, path, userId])
  return path
}

/** Superuser seed of an object (used where the policy path is not the subject of the test). */
async function seedObject(agencyId, consignmentId, ext = 'jpg') {
  const path = `${agencyId}/${consignmentId}/${uid()}.${ext}`
  await su(`INSERT INTO storage.objects (bucket_id, name, owner) VALUES ($1, $2, NULL)`, [BUCKET, path])
  return path
}

const registerAs = (userId, consignmentId, path, ext = 'jpg', size = 120000) =>
  rpc(userId, REGISTER, [consignmentId, path, TYPE_FOR[ext], size])

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
let ownerA, agencyA, agrA, siteA, dispatcherA, fleetA, financeA, viewerA
let ownerB, agencyB, agrB, siteB, dispatcherB

async function setupFixtures() {
  ownerA = await createUser('pod-owner-a')
  agencyA = await createAgency(ownerA, 'POD A')
  agrA = await seedAgreement(agencyA, 'Acme Cement')
  await seedSite(agencyA, agrA, 'bill_to', 'Head Office')
  siteA = await seedSite(agencyA, agrA, 'ship_to', 'Pune Depot')
  dispatcherA = await seedStaff(agencyA, 'pod-dispatcher-a', 'dispatcher')
  fleetA = await seedStaff(agencyA, 'pod-fleet-a', 'fleet_manager')
  financeA = await seedStaff(agencyA, 'pod-finance-a', 'finance')
  viewerA = await seedStaff(agencyA, 'pod-viewer-a', 'viewer')

  ownerB = await createUser('pod-owner-b')
  agencyB = await createAgency(ownerB, 'POD B')
  agrB = await seedAgreement(agencyB, 'Beta Logistics')
  await seedSite(agencyB, agrB, 'bill_to', 'Head Office')
  siteB = await seedSite(agencyB, agrB, 'ship_to', 'Pune Depot')
  dispatcherB = await seedStaff(agencyB, 'pod-dispatcher-b', 'dispatcher')
}

async function main() {
  await db.exec(BOOTSTRAP)
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
  for (const file of files) {
    try {
      await db.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'))
    } catch (error) {
      throw new Error(`migration ${file} failed: ${firstLine(error)}`)
    }
  }
  console.log(`migrations applied: ${files.length} (last=${files[files.length - 1]})`)
  await setupFixtures()

  // Shared consignments for the read-only and refusal cases (each photo case below uses its own to respect the limit).
  const cA = await newConsignment(dispatcherA, agencyA, agrA, siteA)
  const cA2 = await newConsignment(dispatcherA, agencyA, agrA, siteA)
  const cB = await newConsignment(dispatcherB, agencyB, agrB, siteB)

  await testCase('POD01. bucket consignment-pod is private, 5 MiB, JPEG / PNG / WebP only', async () => {
    const b = await suOne(`SELECT public, file_size_limit, allowed_mime_types FROM storage.buckets WHERE id = $1`, [BUCKET])
    expect(b, 'bucket missing')
    expect(b.public === false, `public=${b.public}`)
    expect(String(b.file_size_limit) === String(MAX_BYTES), `file_size_limit=${b.file_size_limit}`)
    const mimes = [...b.allowed_mime_types].sort().join(',')
    expect(mimes === 'image/jpeg,image/png,image/webp', `mime types ${mimes}`)
  })

  await testCase('POD02. storage upload: dispatcher, fleet manager and finance upload under their own agency; viewer and other agencies refused', async () => {
    const own = await cA
    await uploadAs(dispatcherA, agencyA, own.id, 'jpg')
    await uploadAs(fleetA, agencyA, own.id, 'png')
    await uploadAs(financeA, agencyA, own.id, 'webp')
    const count = await suOne(`SELECT count(*)::int AS n FROM storage.objects WHERE bucket_id = $1 AND name LIKE $2`, [BUCKET, `${agencyA}/${own.id}/%`])
    expect(count.n === 3, `expected 3 objects uploaded, found ${count.n}`)
    await expectRaises(uploadAs(viewerA, agencyA, own.id, 'jpg'), 'row-level security')
    await expectRaises(uploadAs(dispatcherB, agencyA, own.id, 'jpg'), 'row-level security')
    // The object's agency folder must be the consignment's own agency: a B dispatcher cannot write under A's consignment.
    await expectRaises(uploadAs(dispatcherB, agencyB, own.id, 'jpg'), 'row-level security')
  })

  await testCase('POD03. storage upload refuses a bad leaf name, a non-image extension, and another agency\'s consignment', async () => {
    const own = await cA
    await expectRaises(
      asUser(dispatcherA, `INSERT INTO storage.objects (bucket_id, name, owner) VALUES ($1, $2, $3)`, [BUCKET, `${agencyA}/${own.id}/evil.jpg`, dispatcherA]),
      'row-level security'
    )
    await expectRaises(
      asUser(dispatcherA, `INSERT INTO storage.objects (bucket_id, name, owner) VALUES ($1, $2, $3)`, [BUCKET, `${agencyA}/${own.id}/${uid()}.gif`, dispatcherA]),
      'row-level security'
    )
    const cBid = (await cB).id
    await expectRaises(uploadAs(dispatcherA, agencyA, cBid, 'jpg'), 'row-level security')
  })

  await testCase('POD04. register: an uploaded photo is registered once; the same request replays and a path reused for another consignment is refused', async () => {
    const own = await cA
    const path = await uploadAs(dispatcherA, agencyA, own.id, 'jpg')
    const first = await registerAs(dispatcherA, own.id, path, 'jpg')
    expect(first.ok === true && first.replay !== true && first.photo_count === 1, `first ${JSON.stringify(first)}`)
    const replay = await registerAs(dispatcherA, own.id, path, 'jpg')
    expect(replay.ok === true && replay.replay === true && replay.photo_id === first.photo_id, `replay ${JSON.stringify(replay)}`)
    const rows = await suOne(`SELECT count(*)::int AS n FROM public.agency_consignment_pod_photos WHERE storage_path = $1`, [path])
    expect(rows.n === 1, `replay wrote a second row: ${rows.n}`)
    const other = await cA2
    const reuse = await registerAs(dispatcherA, other.id, path, 'jpg')
    expect(reuse.ok === false && reuse.error === 'path_in_use', `path reuse ${JSON.stringify(reuse)}`)
  })

  await testCase('POD05. register refuses a bad path, a mismatched content type, a bad size, and a missing object', async () => {
    const own = await cA
    const other = await cA2
    const path = await uploadAs(dispatcherA, agencyA, own.id, 'jpg')

    const badType = await rpc(dispatcherA, REGISTER, [own.id, path, 'image/png', 120000])
    expect(badType.ok === false && badType.error === 'invalid_content_type', `type ${JSON.stringify(badType)}`)

    const zero = await registerAs(dispatcherA, own.id, path, 'jpg', 0)
    expect(zero.ok === false && zero.error === 'invalid_size', `zero ${JSON.stringify(zero)}`)
    const big = await registerAs(dispatcherA, own.id, path, 'jpg', MAX_BYTES + 1)
    expect(big.ok === false && big.error === 'invalid_size', `big ${JSON.stringify(big)}`)

    const wrongConsignment = `${agencyA}/${other.id}/${uid()}.jpg`
    const r1 = await registerAs(dispatcherA, own.id, wrongConsignment, 'jpg')
    expect(r1.ok === false && r1.error === 'invalid_path', `consignment prefix ${JSON.stringify(r1)}`)

    const wrongAgency = `${agencyB}/${own.id}/${uid()}.jpg`
    const r2 = await registerAs(dispatcherA, own.id, wrongAgency, 'jpg')
    expect(r2.ok === false && r2.error === 'invalid_path', `agency prefix ${JSON.stringify(r2)}`)

    const badLeaf = `${agencyA}/${own.id}/photo.jpg`
    const r3 = await registerAs(dispatcherA, own.id, badLeaf, 'jpg')
    expect(r3.ok === false && r3.error === 'invalid_path', `leaf ${JSON.stringify(r3)}`)

    const missing = `${agencyA}/${own.id}/${uid()}.jpg`
    const r4 = await registerAs(dispatcherA, own.id, missing, 'jpg')
    expect(r4.ok === false && r4.error === 'object_not_found', `missing ${JSON.stringify(r4)}`)
  })

  await testCase('POD06. three photos per consignment: a fourth is refused by the RPC, by the storage policy and by the table trigger', async () => {
    const c = await newConsignment(dispatcherA, agencyA, agrA, siteA)
    const paths = []
    for (let i = 0; i < 3; i++) {
      const p = await uploadAs(dispatcherA, agencyA, c.id, 'jpg')
      const r = await registerAs(dispatcherA, c.id, p, 'jpg')
      expect(r.ok === true && r.photo_count === i + 1, `photo ${i + 1} ${JSON.stringify(r)}`)
      paths.push(p)
    }
    // Storage: a fourth object for a full consignment is refused by the INSERT policy.
    await expectRaises(uploadAs(dispatcherA, agencyA, c.id, 'jpg'), 'row-level security')
    // RPC: a fourth registration (object seeded by the superuser so only the count is tested) is refused.
    const fourth = await seedObject(agencyA, c.id, 'jpg')
    const refused = await registerAs(dispatcherA, c.id, fourth, 'jpg')
    expect(refused.ok === false && refused.error === 'too_many_photos' && refused.photo_count === 3, `fourth ${JSON.stringify(refused)}`)
    // Trigger backstop: a direct superuser insert of a fourth row is refused.
    await expectRaises(
      su(
        `INSERT INTO public.agency_consignment_pod_photos (agency_id, consignment_id, storage_path, content_type, size_bytes)
         VALUES ($1, $2, $3, 'image/jpeg', 1000)`,
        [agencyA, c.id, fourth]
      ),
      'at most 3'
    )
    const n = await suOne(`SELECT count(*)::int AS n FROM public.agency_consignment_pod_photos WHERE consignment_id = $1`, [c.id])
    expect(n.n === 3, `count ${n.n}`)
  })

  await testCase('POD07. cross-agency isolation: another agency cannot register, list or read a photo of this agency', async () => {
    const own = await cA
    const path = await uploadAs(dispatcherA, agencyA, own.id, 'jpg')
    const registered = await registerAs(dispatcherA, own.id, path, 'jpg')
    expect(registered.ok === true, `setup ${JSON.stringify(registered)}`)

    // B's prefix on A's consignment: the prefix passes for B only if B owns the consignment; it does not, so not_found.
    const bPath = `${agencyB}/${own.id}/${uid()}.jpg`
    await su(`INSERT INTO storage.objects (bucket_id, name, owner) VALUES ($1, $2, NULL)`, [BUCKET, bPath])
    const bReg = await registerAs(dispatcherB, own.id, bPath, 'jpg')
    expect(bReg.ok === false && bReg.error === 'not_found', `B register on A consignment ${JSON.stringify(bReg)}`)

    const bList = await rpc(dispatcherB, LIST, [own.id])
    expect(bList.ok === false && bList.error === 'not_found', `B list ${JSON.stringify(bList)}`)

    const bRead = await asUser(dispatcherB, `SELECT count(*)::int AS n FROM storage.objects WHERE bucket_id = $1 AND name = $2`, [BUCKET, path])
    expect(bRead.rows[0].n === 0, `B reads A object: ${bRead.rows[0].n}`)

    const bTable = await asUser(dispatcherB, `SELECT count(*)::int AS n FROM public.agency_consignment_pod_photos WHERE consignment_id = $1`, [own.id])
    expect(bTable.rows[0].n === 0, `B reads A metadata: ${bTable.rows[0].n}`)
  })

  await testCase('POD08. scope matrix: dispatcher, fleet manager and finance register and list; viewer is refused for both', async () => {
    for (const [who, ext] of [[dispatcherA, 'jpg'], [fleetA, 'png'], [financeA, 'webp']]) {
      const c = await newConsignment(dispatcherA, agencyA, agrA, siteA)
      const p = await uploadAs(who, agencyA, c.id, ext)
      const r = await registerAs(who, c.id, p, ext)
      expect(r.ok === true, `register by ${who}: ${JSON.stringify(r)}`)
      const l = await rpc(who, LIST, [c.id])
      expect(l.ok === true && l.photos.length === 1 && l.agency_id === agencyA, `list by ${who}: ${JSON.stringify(l)}`)
    }

    const c = await cA
    const p = await uploadAs(dispatcherA, agencyA, c.id, 'jpg')
    const viewerReg = await registerAs(viewerA, c.id, p, 'jpg')
    expect(viewerReg.ok === false && viewerReg.error === 'forbidden_scope', `viewer register ${JSON.stringify(viewerReg)}`)
    const viewerList = await rpc(viewerA, LIST, [c.id])
    expect(viewerList.ok === false && viewerList.error === 'forbidden_scope', `viewer list ${JSON.stringify(viewerList)}`)
    const viewerRows = await asUser(viewerA, `SELECT count(*)::int AS n FROM public.agency_consignment_pod_photos`)
    expect(viewerRows.rows[0].n === 0, `viewer metadata rows ${viewerRows.rows[0].n}`)
    await expectRaises(uploadAs(viewerA, agencyA, c.id, 'jpg'), 'row-level security')
  })

  await testCase('POD09. list returns metadata for the consignment and the agency id; no client can read the photos of another consignment', async () => {
    const c = await newConsignment(dispatcherA, agencyA, agrA, siteA)
    const p = await uploadAs(dispatcherA, agencyA, c.id, 'jpg')
    await registerAs(dispatcherA, c.id, p, 'jpg', 98765)
    const l = await rpc(dispatcherA, LIST, [c.id])
    expect(l.ok === true && l.agency_id === agencyA && l.max_photos === 3, JSON.stringify(l))
    expect(l.photos.length === 1, `photo count ${l.photos.length}`)
    const photo = l.photos[0]
    expect(photo.storage_path === p && photo.content_type === 'image/jpeg' && Number(photo.size_bytes) === 98765, JSON.stringify(photo))
    expect(!('uploaded_by' in photo) && !('agency_id' in photo), 'list leaks uploader or agency per photo')

    const empty = await newConsignment(dispatcherA, agencyA, agrA, siteA)
    const le = await rpc(dispatcherA, LIST, [empty.id])
    expect(le.ok === true && le.photos.length === 0 && le.agency_id === agencyA, `empty ${JSON.stringify(le)}`)
  })

  await testCase('POD10. anon sees no photo object or metadata and cannot call register or list', async () => {
    const c = await cA
    const objects = await asAnon(`SELECT count(*)::int AS n FROM storage.objects WHERE bucket_id = $1`, [BUCKET])
    expect(objects.rows[0].n === 0, `anon sees ${objects.rows[0].n} objects`)
    await expectRaises(
      asAnon(REGISTER, [c.id, `${agencyA}/${c.id}/${uid()}.jpg`, 'image/jpeg', 1000]),
      'permission denied'
    )
    await expectRaises(asAnon(LIST, [c.id]), 'permission denied')
    await expectRaises(asAnon(`SELECT count(*) FROM public.agency_consignment_pod_photos`), 'permission denied')
  })

  await testCase('POD11. metadata is append-only: UPDATE and DELETE are refused for superuser and staff; no client INSERT', async () => {
    const c = await newConsignment(dispatcherA, agencyA, agrA, siteA)
    const p = await uploadAs(dispatcherA, agencyA, c.id, 'jpg')
    const r = await registerAs(dispatcherA, c.id, p, 'jpg')
    const photoId = r.photo_id

    await expectRaises(su(`UPDATE public.agency_consignment_pod_photos SET size_bytes = 1 WHERE id = $1`, [photoId]), 'append-only')
    await expectRaises(su(`DELETE FROM public.agency_consignment_pod_photos WHERE id = $1`, [photoId]), 'append-only')
    await expectRaises(asUser(dispatcherA, `UPDATE public.agency_consignment_pod_photos SET size_bytes = 1 WHERE id = $1`, [photoId]), 'permission denied')
    await expectRaises(asUser(dispatcherA, `DELETE FROM public.agency_consignment_pod_photos WHERE id = $1`, [photoId]), 'permission denied')
    await expectRaises(
      asUser(
        dispatcherA,
        `INSERT INTO public.agency_consignment_pod_photos (agency_id, consignment_id, storage_path, content_type, size_bytes)
         VALUES ($1, $2, $3, 'image/jpeg', 1000)`,
        [agencyA, c.id, `${agencyA}/${c.id}/${uid()}.jpg`]
      ),
      'permission denied'
    )
    const still = await suOne(`SELECT size_bytes FROM public.agency_consignment_pod_photos WHERE id = $1`, [photoId])
    expect(String(still.size_bytes) === '120000', `photo changed: ${still.size_bytes}`)
  })

  await testCase('POD12. storage: no client UPDATE or DELETE of a photo object (no policy); the object stays', async () => {
    const c = await newConsignment(dispatcherA, agencyA, agrA, siteA)
    const p = await uploadAs(dispatcherA, agencyA, c.id, 'jpg')
    const del = await asUser(dispatcherA, `DELETE FROM storage.objects WHERE bucket_id = $1 AND name = $2`, [BUCKET, p])
    expect(del.affectedRows === 0, `delete affected ${del.affectedRows}`)
    const upd = await asUser(dispatcherA, `UPDATE storage.objects SET name = $3 WHERE bucket_id = $1 AND name = $2`, [BUCKET, p, `${p}.moved`])
    expect(upd.affectedRows === 0, `update affected ${upd.affectedRows}`)
    const still = await suOne(`SELECT count(*)::int AS n FROM storage.objects WHERE bucket_id = $1 AND name = $2`, [BUCKET, p])
    expect(still.n === 1, `object gone: ${still.n}`)
  })

  await testCase('POD13. table privileges: RLS on, authenticated SELECT only, no INSERT, UPDATE or DELETE grant', async () => {
    const info = await suOne(
      `SELECT c.relrowsecurity AS rls,
              has_table_privilege('authenticated', 'public.agency_consignment_pod_photos', 'INSERT') AS i,
              has_table_privilege('authenticated', 'public.agency_consignment_pod_photos', 'UPDATE') AS u,
              has_table_privilege('authenticated', 'public.agency_consignment_pod_photos', 'DELETE') AS d,
              has_table_privilege('authenticated', 'public.agency_consignment_pod_photos', 'SELECT') AS s,
              has_table_privilege('anon', 'public.agency_consignment_pod_photos', 'SELECT') AS anon_s
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = 'agency_consignment_pod_photos'`
    )
    expect(info.rls === true, 'RLS not enabled')
    expect(info.s === true && info.i === false && info.u === false && info.d === false, JSON.stringify(info))
    expect(info.anon_s === false, 'anon holds SELECT')
  })

  await testCase('POD14. public tracking output never carries a photo path, a photo or a photo count', async () => {
    const c = await cA
    const photo = await suOne(`SELECT storage_path FROM public.agency_consignment_pod_photos WHERE consignment_id = $1 LIMIT 1`, [c.id])
    expect(photo, 'setup: no photo on the consignment')
    const token = (await suOne(`SELECT tracking_token FROM public.agency_consignments WHERE id = $1`, [c.id])).tracking_token
    const out = (await asAnon(`SELECT public.public_track_consignment($1) AS r`, [token])).rows[0].r
    const text = JSON.stringify(out)
    expect(out.ok !== false, `tracking refused: ${text}`)
    expect(!text.includes(photo.storage_path), 'tracking output contains the photo path')
    // Field names and the bucket id only; the agency name in this fixture happens to contain "POD".
    expect(!/consignment-pod|storage_path|photo_count|"photos"|"photo_id"|pod_photo/i.test(text), `tracking output mentions a photo: ${text}`)
  })

  const passed = results.filter((r) => r.pass).length
  const failed = results.filter((r) => !r.pass)
  console.log(`\n${passed}/${results.length} passed`)
  if (failed.length > 0) {
    console.log('FAILED:')
    for (const f of failed) console.log(`  - ${f.name}: ${f.detail}`)
    process.exit(1)
  }
}

try {
  await main()
} catch (error) {
  console.error(`FAIL: ${firstLine(error)}`)
  process.exit(1)
} finally {
  await db.close()
}
