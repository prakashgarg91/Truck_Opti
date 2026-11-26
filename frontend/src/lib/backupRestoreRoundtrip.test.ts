// @vitest-environment node
// Golden-path regression (data-backup): a backup -> Drive -> restore
// round-trip proven for EVERY persisted table, on three axes:
//   1. exact fidelity — data tables byte-identical AND application-owned
//      sync_meta rows (key, value, updated_at) unchanged, with only the
//      engine-generated `drive.*` bookkeeping excluded from the comparison;
//   2. fresh-device — vi.resetModules() re-evaluates ./localDb and ./backup,
//      so restore runs against a genuinely new PGlite instance with freshly
//      seeded defaults, no Drive linkage rows and cleared in-memory token
//      state, and must discover the backup by name;
//   3. fail-safe — wrong password, corrupted ciphertext and failed download
//      each reject and leave every local table (incl. drive.* rows and
//      local-only data written after the backup) byte-identical.
// Scope note: transport is a fake Drive (same REST surface as driveClient);
// real Google Drive, real browser IndexedDB persistence and cross-device
// transfer are NOT covered here — only the engine's own contract.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PGlite as PGliteType } from '@electric-sql/pglite'
import { getLocalDb, resetLocalDbForTests } from './localDb'
import { backupNow, driveTokenStore, restoreNow } from './backup'
import type { DriveTransport } from './driveClient'

const enc = new TextEncoder()
const dec = new TextDecoder()

// Fixed millisecond-precision stamps: exact through TIMESTAMPTZ even when
// values are read back through a JS Date (which holds only milliseconds).
const APP_LOCALE_STAMP = '2024-05-04T05:04:03.002Z'
const FLEET_SORT_STAMP = '2023-11-30T23:59:58.123Z'

type MetaRow = { key: string; value: string; updated_at: unknown }

function norm(v: unknown): unknown {
  return v instanceof Date ? v.toISOString() : v
}

async function rows(db: PGliteType, table: string): Promise<Record<string, unknown>[]> {
  const r = await db.query<Record<string, unknown>>(`SELECT * FROM ${table} ORDER BY 1`)
  return r.rows.map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, norm(v)])))
}

// Dump of every persisted table INCLUDING sync_meta (drive.* bookkeeping
// rows included): the invariant a failed restore must not change at all.
async function dumpAll(db: PGliteType): Promise<string> {
  const parts: string[] = []
  for (const t of ['trucks', 'cartons', 'agency_profiles', 'sync_meta']) {
    parts.push(`${t}=${JSON.stringify(await rows(db, t))}`)
  }
  return parts.join('|')
}

async function dumpData(db: PGliteType): Promise<string> {
  const parts: string[] = []
  for (const t of ['trucks', 'cartons', 'agency_profiles']) {
    parts.push(`${t}=${JSON.stringify(await rows(db, t))}`)
  }
  return parts.join('|')
}

// Application-owned sync_meta: everything EXCEPT the `drive.*` keys the
// backup/restore engine itself generates (drive.fileId, drive.rev,
// drive.lastBackupAt, drive.lastHash, drive.lastRestoreAt). key, value AND
// updated_at must round-trip exactly.
async function appOwnedMeta(db: PGliteType): Promise<MetaRow[]> {
  const r = await db.query<MetaRow>(
    `SELECT key, value, updated_at FROM sync_meta WHERE key NOT LIKE 'drive.%' ORDER BY key`)
  return r.rows.map((m) => ({ key: m.key, value: m.value, updated_at: norm(m.updated_at) }))
}

async function populateAllTables(db: PGliteType): Promise<void> {
  await db.query(
    `INSERT INTO trucks(id,name,length,width,height,capacity,cost_per_km,available,category)
     VALUES('t-rt','Roundtrip Truck 14ft',427,198,198,4000,22,6,'Medium Commercial')`)
  await db.query(
    `INSERT INTO cartons(id,name,length,width,height,weight,fragile,stackable)
     VALUES('c-rt','Std Carton',60,40,40,12,true,true)`)
  await db.query(
    `INSERT INTO agency_profiles(id,role,company_name,contact_name,google_sub,email)
     VALUES('a-rt','agency','Roundtrip Logistics','Ravi','sub-rt-9','ops@roundtrip.in')`)
  await db.query(`INSERT INTO sync_meta(key,value,updated_at) VALUES('app.locale','en-IN',$1)`, [APP_LOCALE_STAMP])
  await db.query(`INSERT INTO sync_meta(key,value,updated_at) VALUES('ui.fleetSort','capacity',$1)`, [FLEET_SORT_STAMP])
}

function toBase64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(bin)
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

// Fake Drive implementing the REST surface driveClient.ts uses (same
// behavior as the one in backup.test.ts, kept local to this file).
function fakeDrive() {
  const files = new Map<string, { name: string; revs: { rev: string; bytes: Uint8Array; hash: string }[] }>()
  let seq = 0
  const transport: DriveTransport = async (url, opts = {}) => {
    const u = new URL(url)
    if (u.pathname.startsWith('/upload/drive/v3/files')) {
      const parts = u.pathname.split('/')
      const id = parts.length > 5 ? parts[5] : null
      const raw = new Uint8Array(await (opts.body as Blob).arrayBuffer())
      const text = dec.decode(raw.slice(0, 4000))
      const meta = JSON.parse(text.slice(text.indexOf('{'), text.indexOf('}\r\n--') + 1))
      const boundary = (opts.headers as Record<string, string>)['Content-Type'].split('boundary=')[1]
      const marker = enc.encode('\r\n\r\n')
      const from = text.indexOf('application/octet-stream')
      let hs = -1
      outer: for (let i = from; i + marker.length <= raw.length; i++) {
        for (let j = 0; j < marker.length; j++) {
          if (raw[i + j] !== marker[j]) continue outer
        }
        hs = i
        break
      }
      const bytes = raw.slice(hs + marker.length, raw.length - `\r\n--${boundary}--`.length)
      if (id) {
        const f = files.get(id)
        if (!f) return new Response('x', { status: 404 })
        const rev = 'r' + (++seq)
        f.revs.push({ rev, bytes, hash: meta.appProperties.snapshotHash })
        return Response.json({ id, headRevisionId: rev })
      }
      const nid = 'f' + (++seq)
      files.set(nid, { name: meta.name, revs: [{ rev: 'r' + seq, bytes, hash: meta.appProperties.snapshotHash }] })
      return Response.json({ id: nid, headRevisionId: 'r' + seq })
    }
    if (u.pathname.startsWith('/drive/v3/files/')) {
      const id = u.pathname.split('/').pop() as string
      const f = files.get(id)
      if (!f) return new Response('x', { status: 404 })
      if (u.searchParams.get('alt') === 'media') return new Response(f.revs[f.revs.length - 1].bytes as BodyInit)
      const top = f.revs[f.revs.length - 1]
      return Response.json({ id, name: f.name, headRevisionId: top.rev, appProperties: { snapshotHash: top.hash } })
    }
    if (u.pathname === '/drive/v3/files') {
      const q = u.searchParams.get('q') ?? ''
      const m = q.match(/name = '([^']+)'/)
      const matches = [...files.entries()]
        .filter(([, f]) => f.name === m?.[1])
        .map(([id, f]) => ({ id, name: f.name }))
      return Response.json({ files: matches })
    }
    return new Response('x', { status: 400 })
  }
  return { transport, files }
}

async function driveFileId(db: PGliteType): Promise<string> {
  const r = await db.query<{ value: string }>(`SELECT value FROM sync_meta WHERE key='drive.fileId'`)
  return r.rows[0].value
}

describe('backup/restore round-trip (golden path: data-backup)', () => {
  beforeEach(async () => {
    await resetLocalDbForTests(await getLocalDb())
    driveTokenStore.clear()
  })

  it('restores every persisted table exactly, including application sync_meta with updated_at', async () => {
    const drive = fakeDrive()
    const db = await getLocalDb()
    // denylisted key: excluded from snapshots by design, must vanish on restore
    await db.query(`INSERT INTO sync_meta(key,value,updated_at) VALUES('drive.token','sekret-token-value',NOW())`)
    await populateAllTables(db)

    const dataBefore = await dumpData(db)
    const metaBefore = await appOwnedMeta(db)
    expect(metaBefore).toHaveLength(2)
    // anchors: updated_at really holds the fixed stamps we set (not vacuous)
    expect(new Date(String(metaBefore[0].updated_at)).getTime()).toBe(Date.parse(APP_LOCALE_STAMP))
    expect(new Date(String(metaBefore[1].updated_at)).getTime()).toBe(Date.parse(FLEET_SORT_STAMP))

    const up = await backupNow({ transport: drive.transport })
    expect(up.conflict).toBeFalsy()
    // drive.token is filtered by the credential denylist at export
    expect(up.tables).toEqual({ trucks: 1, cartons: 1, agency_profiles: 1, sync_meta: 2 })

    await db.exec('TRUNCATE trucks, cartons, agency_profiles, sync_meta')
    // the wipe really emptied every table: the fidelity checks below are not vacuous
    expect(await dumpAll(db)).toBe('trucks=[]|cartons=[]|agency_profiles=[]|sync_meta=[]')

    const down = await restoreNow({ transport: drive.transport })
    expect(down.tables).toEqual({ trucks: 1, cartons: 1, agency_profiles: 1, sync_meta: 2 })

    expect(await dumpData(db)).toBe(dataBefore)
    // application-owned sync_meta rows — key, value AND updated_at — identical
    expect(await appOwnedMeta(db)).toEqual(metaBefore)
    // the denylisted credential never came back through the snapshot
    const token = await db.query(`SELECT value FROM sync_meta WHERE key='drive.token'`)
    expect(token.rows).toEqual([])
    // restore bookkeeping WAS generated (the rows legitimately excluded above)
    const stamp = await db.query(`SELECT value FROM sync_meta WHERE key='drive.lastRestoreAt'`)
    expect(stamp.rows).toHaveLength(1)
  })

  it('brand-new device: fresh app start (new DB, cleared module state) discovers and restores the backup', async () => {
    const drive = fakeDrive()
    const oldDb = await getLocalDb()
    await oldDb.query(
      `INSERT INTO trucks(id,name,length,width,height,capacity,cost_per_km,available)
       VALUES('t-fresh','Fleet A',300,160,160,1200,15,2)`)
    await oldDb.query(`INSERT INTO sync_meta(key,value,updated_at) VALUES('app.locale','hi-IN',$1)`, [APP_LOCALE_STAMP])
    const metaBeforeBackup = await appOwnedMeta(oldDb)
    const up = await backupNow({ password: 'device-pw', transport: drive.transport })
    expect(up.encrypted).toBe(true)

    // Fresh application start: re-evaluate the module registry so ./localDb
    // and ./backup start from scratch — new PGlite singleton, schema +
    // default fleet seeding run again, empty sync_meta, fresh driveTokenStore.
    vi.resetModules()
    const { getLocalDb: freshGetLocalDb, DEFAULT_INDIAN_TRUCKS: freshDefaults } = await import('./localDb')
    const { restoreNow: freshRestoreNow, driveTokenStore: freshTokens } = await import('./backup')

    const freshDb = await freshGetLocalDb()
    expect(freshDb).not.toBe(oldDb) // genuinely new database instance
    expect(freshTokens.get()).toBeNull() // in-memory token state cleared
    const seeded = await freshDb.query<{ name: string }>(`SELECT name FROM trucks ORDER BY name`)
    expect(seeded.rows.map((r) => r.name)).toEqual(freshDefaults.map((t) => t.name).sort())
    const linkage = await freshDb.query(`SELECT value FROM sync_meta WHERE key='drive.fileId'`)
    expect(linkage.rows).toEqual([]) // no Drive linkage: restore must find the file by name

    const down = await freshRestoreNow({ password: 'device-pw', transport: drive.transport })
    expect(down.encrypted).toBe(true)
    expect(down.fileId).toBe(up.fileId) // discovered the very file we uploaded

    const fleet = await freshDb.query<{ name: string }>(`SELECT name FROM trucks`)
    expect(fleet.rows).toEqual([{ name: 'Fleet A' }]) // seeded defaults replaced by the backed-up fleet
    // app sync_meta — including updated_at — survived onto the new device
    expect(await appOwnedMeta(freshDb)).toEqual(metaBeforeBackup)
    const stamp = await freshDb.query(`SELECT value FROM sync_meta WHERE key='drive.lastRestoreAt'`)
    expect(stamp.rows).toHaveLength(1)
  })

  describe('failed restores preserve every local table', () => {
    // Back up a populated device, then add data that exists ONLY locally, so
    // "preserved" is non-vacuous: a wrongly-executed import would truncate and
    // replace it, and any partial write would show in the dump.
    async function populatedBackup(): Promise<{ db: PGliteType; drive: ReturnType<typeof fakeDrive>; dumpBefore: string }> {
      const drive = fakeDrive()
      const db = await getLocalDb()
      await populateAllTables(db)
      const up = await backupNow({ password: 'right-pw', transport: drive.transport })
      expect(up.conflict).toBeFalsy()
      await db.query(
        `INSERT INTO trucks(id,name,length,width,height,capacity,cost_per_km,available)
         VALUES('t-local','Local Only',200,140,140,700,10,1)`)
      await db.query(`INSERT INTO sync_meta(key,value,updated_at) VALUES('local.note','not-in-backup',NOW())`)
      return { db, drive, dumpBefore: await dumpAll(db) }
    }

    it('wrong password rejects and leaves all tables byte-identical', async () => {
      const { db, drive, dumpBefore } = await populatedBackup()
      await expect(restoreNow({ password: 'wrong-pw', transport: drive.transport }))
        .rejects.toThrow(/wrong password|corrupt/i)
      expect(await dumpAll(db)).toBe(dumpBefore)
    })

    it('corrupted backup (damaged ciphertext) rejects and leaves all tables byte-identical', async () => {
      const { db, drive, dumpBefore } = await populatedBackup()
      const fileId = await driveFileId(db)
      const stored = drive.files.get(fileId)!.revs[0].bytes
      const env = JSON.parse(dec.decode(stored)) as { ciphertext: string }
      const ct = fromBase64(env.ciphertext)
      ct[ct.length - 1] ^= 0xff // damage the GCM tag: authenticated decryption must fail
      env.ciphertext = toBase64(ct)
      const corrupted = enc.encode(JSON.stringify(env))
      const serveCorrupted: DriveTransport = async (url, init) => {
        if (new URL(url).searchParams.get('alt') === 'media') return new Response(corrupted as BodyInit)
        return drive.transport(url, init)
      }
      await expect(restoreNow({ password: 'right-pw', transport: serveCorrupted, fileId }))
        .rejects.toThrow(/wrong password|corrupt/i)
      expect(await dumpAll(db)).toBe(dumpBefore)
    })

    it('failed download (HTTP 500 mid-restore) rejects and leaves all tables byte-identical', async () => {
      const { db, drive, dumpBefore } = await populatedBackup()
      const fileId = await driveFileId(db)
      const downloadBreaks: DriveTransport = async (url, init) => {
        if (new URL(url).searchParams.get('alt') === 'media') return new Response('boom', { status: 500 })
        return drive.transport(url, init)
      }
      await expect(restoreNow({ password: 'right-pw', transport: downloadBreaks, fileId }))
        .rejects.toThrow(/drive download 500/i)
      expect(await dumpAll(db)).toBe(dumpBefore)
    })
  })
})
