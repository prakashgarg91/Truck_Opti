import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
const REPO = 'E:/scratch/truckopti-secfix'
const BASE = join(REPO, 'frontend', 'node_modules', '@electric-sql', 'pglite')
const { PGlite } = await import(pathToFileURL(join(BASE, 'dist', 'index.js')).href)
const { uuid_ossp } = await import(pathToFileURL(join(BASE, 'dist', 'contrib', 'uuid_ossp.js')).href)
const { BOOTSTRAP } = await import(pathToFileURL(join(REPO, 'scripts', '_pgliteBootstrap.mjs')).href)
const db = await PGlite.create({ extensions: { uuid_ossp } })
await db.exec(BOOTSTRAP)
for (const f of readdirSync(join(REPO, 'supabase', 'migrations')).filter((f) => f.endsWith('.sql')).sort()) {
  await db.exec(readFileSync(join(REPO, 'supabase', 'migrations', f), 'utf8'))
}
const q = async (s, p=[]) => (await db.query(s, p)).rows
console.log(await q(`SELECT p.oid::regprocedure::text s, p.prosecdef, p.proconfig::text cfg FROM pg_proc p WHERE proname IN ('ensure_shipment_document_numbers','generate_invoice_number','generate_lr_number','is_admin_user')`))
console.log(await q(`SELECT has_table_privilege('authenticated','public.users','SELECT') sel, has_table_privilege('authenticated','public.users','UPDATE') upd, has_table_privilege('authenticated','public.users','REFERENCES') ref, has_table_privilege('authenticated','public.users','TRIGGER') trg`))
console.log(await q(`SELECT p.oid::regprocedure::text s, p.prosrc FROM pg_proc p WHERE proname='generate_invoice_number'`))
process.exit(0)
