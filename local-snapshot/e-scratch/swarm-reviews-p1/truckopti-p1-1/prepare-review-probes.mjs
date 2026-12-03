import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const root = 'E:/scratch/truckopti-ultra'
const read = (file) => readFileSync(`${root}/${file}`, 'utf8')
function replace(text, anchor, replacement) {
  if (!text.includes(anchor)) throw Error(`Missing anchor: ${anchor}`)
  return text.replace(anchor, replacement)
}

let audit = read('scripts/secrets_audit.mjs')
audit = replace(audit, "path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')", JSON.stringify(root))
audit = replace(audit, "process.env.SECRETS_AUDIT_DIST || 'D:/tmp/secrets-audit-dist'", "path.join(ROOT, 'frontend', 'dist')")
audit = replace(audit, "['ls-files', '-z']", "['-c', `safe.directory=${ROOT}`, 'ls-files', '-z']")
const buildStart = audit.indexOf('  let builtCount = 0;')
const buildEnd = audit.indexOf('  const allowedCounts', buildStart)
if (buildStart === -1 || buildEnd === -1) throw Error('Missing audit bounds')
audit = audit.slice(0, buildStart) + `  const builtCount = scanBuild(findings);
  const buildNote = 'existing artifact';
  scanText('logs/to136-admin-rls-proof.json', fs.readFileSync(path.join(ROOT, 'logs/to136-admin-rls-proof.json'), 'utf8'), findings, false);

` + audit.slice(buildEnd)
writeFileSync('secrets-read-only.mjs', audit)

let journey = read('scripts/subscription_journey.db.test.mjs')
journey = replace(journey, "from './_pgliteBootstrap.mjs'", `from '${pathToFileURL(`${root}/scripts/_pgliteBootstrap.mjs`).href}'`)
journey = replace(journey, "const REPO_ROOT = resolve(here, '..')", `const REPO_ROOT = '${root}'`)
const anchor = "  await jc('J8', 'the money modules did not disturb the subscription', async () => {"
journey = replace(journey, anchor, `  await jc('Review', 'expense retry after expiry preserves the expense but returns SB002', async () => {
    const d = await dayOffset(-1)
    const sql = \`SELECT public.agency_expense_record($1::uuid, 'toll', 25000, $2::date, 'NH48 toll', 'review-replay') AS r\`
    expectOk(await call(A.owner, sql, [S.trucks[0], d]), 'first expense')
    await db.exec('BEGIN')
    try {
      await su(\`UPDATE public.subscriptions SET status = 'expired' WHERE agency_id = $1 AND status = 'active'\`, [A.id])
      await db.exec('SAVEPOINT review_retry')
      await actAs(A.owner)
      let code
      try {
        await db.query(sql, [S.trucks[0], d])
      } catch (error) {
        code = error.code
      } finally {
        await db.exec('ROLLBACK TO SAVEPOINT review_retry')
      }
      expect(code === 'SB002', 'expense retry returned ' + code)
      expect(await count(\`SELECT count(*) AS n FROM public.agency_expenses WHERE agency_id = $1 AND idempotency_key = 'review-replay'\`, [A.id]) === 1, 'expense count')
    } finally {
      await db.exec('ROLLBACK')
    }
  })

  await jc('Review', 'count-free commands leave no advisory locks, while quota checks hold one', async () => {
    const lockCount = async () => (await db.query(\`SELECT count(*)::int AS n FROM pg_locks WHERE pid = pg_backend_pid() AND locktype = 'advisory'\`)).rows[0].n
    await actAsService()
    await db.exec('BEGIN')
    try {
      await su(\`UPDATE public.subscriptions SET plan_id = (SELECT id FROM public.subscription_plans WHERE tier = 'growth') WHERE agency_id = $1 AND status = 'active'\`, [A.id])
      for (const action of ['record_add', 'settle', 'erp', 'order_import']) {
        await db.query(\`SELECT public.agency_subscription_assert($1::uuid, $2::text, $3::int)\`, [A.id, action, action === 'order_import' ? 1 : 0])
        expect(await lockCount() === (action === 'order_import' ? 1 : 0), action + ' advisory lock count')
      }
    } finally {
      await db.exec('ROLLBACK')
    }
  })

${anchor}`)
const importAnchor = "  await jc('J2', 'a load plan for order 1 is saved on truck 1 and approved within the trial', async () => {"
journey = replace(journey, importAnchor, `  await jc('Review', 'the real order RPC accepts orders 3–200 and rejects order 201 atomically', async () => {
    const make = (i) => ({ ...S.importLines[0], line_no: 1, client_order_ref: 'REVIEW-ORD-' + i })
    const lines = Array.from({ length: 198 }, (_, i) => make(i + 3))
    const countOrders = () => count(\`SELECT count(*) AS n FROM public.agency_orders WHERE agency_id = $1\`, [A.id])
    await db.exec('BEGIN')
    try {
      expectOk(await importOrders(A.owner, S.agr, 'review-limit-200', 'review-limit-200', lines), 'at capacity')
      expect(await countOrders() === 200, 'expected 200 orders')
    } finally {
      await db.exec('ROLLBACK')
    }
    const over = await importOrders(A.owner, S.agr, 'review-limit-201', 'review-limit-201', [...lines, make(201)])
    expectSB(over, 'SB001', 'over capacity')
    expect(over.detail.limit === 200 && over.detail.used === 2, JSON.stringify(over.detail))
    expect(await countOrders() === 2, 'over-limit import wrote orders')
  })

${importAnchor}`)
writeFileSync('journey-probes.mjs', journey)
