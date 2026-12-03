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
const files = readdirSync(join(REPO, 'supabase', 'migrations')).filter((f) => f.endsWith('.sql')).sort()
for (const f of files) {
  try { await db.exec(readFileSync(join(REPO, 'supabase', 'migrations', f), 'utf8')) }
  catch (e) { console.log('REPLAY FAIL', f, e.message.split('\n')[0]); process.exit(1) }
}
const q = async (s) => (await db.query(s)).rows
console.log('== anon/public write policies')
for (const r of await q(`SELECT tablename, policyname, cmd, roles::text, qual, with_check FROM pg_policies WHERE schemaname='public' AND cmd IN ('INSERT','UPDATE','DELETE','ALL') AND ('anon' = ANY(roles::text[]) OR 'public' = ANY(roles::text[]) OR roles::text LIKE '%anon%' OR roles::text LIKE '%public%')`)) console.log(JSON.stringify(r))
console.log('== tables where anon has INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER')
for (const r of await q(`SELECT c.relname, c.relkind, has_table_privilege('anon','public.'||quote_ident(c.relname),'INSERT') i, has_table_privilege('anon','public.'||quote_ident(c.relname),'UPDATE') u, has_table_privilege('anon','public.'||quote_ident(c.relname),'DELETE') d, has_table_privilege('anon','public.'||quote_ident(c.relname),'TRUNCATE') t, has_table_privilege('anon','public.'||quote_ident(c.relname),'REFERENCES') ref, has_table_privilege('anon','public.'||quote_ident(c.relname),'TRIGGER') trg FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m') ORDER BY 1`)) {
  if (r.i||r.u||r.d||r.t||r.ref||r.trg) console.log(JSON.stringify(r))
}
console.log('== table count', (await q(`SELECT count(*)::int n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p')`))[0].n)
console.log('== triggers on users/drivers')
for (const r of await q(`SELECT tgname, tgrelid::regclass::text t, pg_get_triggerdef(oid) def FROM pg_trigger WHERE NOT tgisinternal AND tgrelid::regclass::text IN ('public.users','public.drivers')`)) console.log(JSON.stringify(r))
console.log('== users columns'); console.log((await q(`SELECT column_name, data_type FROM information_schema.columns WHERE table_schema='public' AND table_name='users' ORDER BY ordinal_position`)).map(r=>r.column_name).join(', '))
console.log('== drivers columns'); console.log((await q(`SELECT column_name, data_type, column_default FROM information_schema.columns WHERE table_schema='public' AND table_name='drivers' ORDER BY ordinal_position`)).map(r=>r.column_name+':'+r.data_type).join(', '))
console.log('== drivers policies'); for (const r of await q(`SELECT policyname, cmd, roles::text, qual, with_check FROM pg_policies WHERE schemaname='public' AND tablename='drivers'`)) console.log(JSON.stringify(r))
console.log('== users policies'); for (const r of await q(`SELECT policyname, cmd, roles::text, qual, with_check FROM pg_policies WHERE schemaname='public' AND tablename='users'`)) console.log(JSON.stringify(r))
console.log('== is_admin_user sig'); for (const r of await q(`SELECT oid::regprocedure::text s, prosecdef FROM pg_proc WHERE proname='is_admin_user'`)) console.log(JSON.stringify(r))
console.log('== drivers/users unique constraints'); for (const r of await q(`SELECT conrelid::regclass::text t, pg_get_constraintdef(oid) d FROM pg_constraint WHERE conrelid IN ('public.drivers'::regclass,'public.users'::regclass) AND contype IN ('u','p')`)) console.log(JSON.stringify(r))
process.exit(0)
