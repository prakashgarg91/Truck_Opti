import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const candidate = 'E:/scratch/truckopti-ultra'
const base = 'E:/scratch/truckopti-base3'
const pglite = `${candidate}/frontend/node_modules/@electric-sql/pglite/dist`
const load = (path) => import(pathToFileURL(path).href)
const { PGlite } = await load(`${pglite}/index.js`)
const { uuid_ossp } = await load(`${pglite}/contrib/uuid_ossp.js`)
const { BOOTSTRAP } = await load(`${candidate}/scripts/_pgliteBootstrap.mjs`)
const read = (path) => readFileSync(path, 'utf8')
const test = 'subscription_limits.db.test.mjs'
const starter = '20261129000000_starter_limits.sql'
const oldGuard = '20261027000000_subscription_limits.sql'

if (process.argv[2] === 'mutate') {
  for (const [name, root] of Object.entries({ base, candidate })) {
    let harness = read(`${root}/scripts/${test}`)
    harness = harness.replace("from './_pgliteBootstrap.mjs'", `from '${pathToFileURL(`${candidate}/scripts/_pgliteBootstrap.mjs`).href}'`)
    harness = harness.replace("const REPO_ROOT = resolve(here, '..')", `const REPO_ROOT = '${root}'`)
    harness = harness.replace("const PGLITE_BASE = join(REPO_ROOT, 'frontend', 'node_modules', '@electric-sql', 'pglite')", `const PGLITE_BASE = '${pglite}/..'`)
    const source = 'const sqlText = readFileSync(join(MIGRATIONS_DIR, file), \'utf8\')'
    const mutated = `${source.replace('const ', 'let ')}
    if (file === '${oldGuard}') {
      sqlText = sqlText.replace(" AND m.status = 'active'", "")
      sqlText = sqlText.replace(" AND i.status = 'pending'", "")
    }`
    if (!harness.includes(source)) throw Error('migration reader mismatch')
    writeFileSync(resolve(`${name}-mutated.mjs`), harness.replace(source, mutated))
  }
} else {
  const db = await PGlite.create({ extensions: { uuid_ossp } })
  await db.exec(BOOTSTRAP)
  for (const file of readdirSync(`${candidate}/supabase/migrations`).filter((f) => f.endsWith('.sql') && f < starter).sort()) {
    await db.exec(read(`${candidate}/supabase/migrations/${file}`))
  }
  const select = (sql, params = []) => db.query(sql, params).then(({ rows }) => rows)
  const snapshot = () => select(`SELECT tier, id, price_monthly, price_yearly, trucks_limit, users_limit, drivers_limit, shipments_monthly FROM public.subscription_plans ORDER BY tier`)
  const before = await snapshot()
  const migration = read(`${candidate}/supabase/migrations/${starter}`)
  await db.exec(migration)
  const after = await snapshot()
  await db.exec(migration)
  const replay = await snapshot()
  const compact = ({ id, ...plan }) => plan
  console.log(JSON.stringify({
    before: before.find((row) => row.tier === 'starter'),
    after: after.find((row) => row.tier === 'starter'),
    replaySame: JSON.stringify(after) === JSON.stringify(replay),
    otherPlansSame: JSON.stringify(before.filter((row) => row.tier !== 'starter').map(compact)) === JSON.stringify(after.filter((row) => row.tier !== 'starter').map(compact)),
  }, null, 2))

  await db.exec('BEGIN')
  try {
    await db.exec("UPDATE public.subscription_plans SET erp_enabled = false WHERE tier = 'growth'")
    const olderMigration = read(`${candidate}/supabase/migrations/20261035000000_subscription_write_guards.sql`)
    const oldSeed = olderMigration.match(/UPDATE public\.subscription_plans\s+SET erp_enabled\s*=.*?;/s)?.[0]
    if (!oldSeed) throw Error('Older ERP seed statement missing')
    await db.exec(oldSeed)
    const [growth] = await select("SELECT erp_enabled FROM public.subscription_plans WHERE tier = 'growth'")
    await db.exec('SAVEPOINT verify_singleton')
    let deleteCode
    try {
      await db.exec('DELETE FROM public.platform_billing_settings')
    } catch (error) {
      deleteCode = error.code
    } finally {
      await db.exec('ROLLBACK TO SAVEPOINT verify_singleton')
    }
    console.log(JSON.stringify({ oldSeedOverwroteOverride: growth.erp_enabled === true, billingSingletonDeleteCode: deleteCode }))
  } finally {
    await db.exec('ROLLBACK')
  }
  await db.close()
}
