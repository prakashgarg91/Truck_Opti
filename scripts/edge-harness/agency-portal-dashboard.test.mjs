// OPS-17: agency-portal-dashboard counts "today" from midnight in Asia/Kolkata (not UTC), and returns
// the 30-day revenue only to the agency owner and finance staff (the scopes that may read billing in
// _shared/portalScopes.ts). Dispatchers, fleet managers and viewers get thirtyDayRevenue: null.
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { loadFunction } from './run.mjs'

const ENV = {
  SUPABASE_URL: 'http://db.test',
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-key',
}
const AGENCY = 'A'

const handle = await loadFunction('agency-portal-dashboard')

function seed({ owned = [], memberships = [] } = {}) {
  handle.reset({ env: ENV, fetch: null })
  handle.fake
    .onGetUser(() => ({ data: { user: { id: 'user-1' } }, error: null }))
    .onFrom('transport_agencies', (rec) => {
      if (rec.ops.some((op) => op[0] === 'in')) return { data: [{ id: AGENCY, status: 'approved' }], error: null }
      if (rec.ops.some((op) => op[0] === 'eq' && op[1] === 'user_id')) return { data: owned, error: null }
      return { data: { id: AGENCY, company_name: 'Test Agency', status: 'approved' }, error: null }
    })
    .onFrom('agency_memberships', () => ({ data: memberships, error: null }))
    .onFrom('agency_jobs', (rec) => {
      if (rec.ops.some((op) => op[0] === 'eq' && op[1] === 'status' && op[2] === 'delivered')) {
        return { data: [{ fare: 12000 }, { fare: 3000 }], error: null }
      }
      return { data: [], count: 2, error: null }
    })
}

async function snapshot() {
  const res = await handle.call('http://edge.test/agency-portal-dashboard', {
    method: 'POST',
    body: JSON.stringify({ action: 'snapshot' }),
    headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
  })
  assert.equal(res.status, 200)
  return res.json()
}

// Midnight today in Asia/Kolkata, as a UTC instant, computed independently of the function.
function istMidnightIso(now = new Date()) {
  const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(now).split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d) - 330 * 60 * 1000).toISOString()
}

describe('agency-portal-dashboard (OPS-17)', () => {
  test('"today" counts jobs created since midnight in Asia/Kolkata', async () => {
    seed({ owned: [{ id: AGENCY, status: 'approved' }] })
    const expected = istMidnightIso()
    await snapshot()
    const todayQuery = handle.fake.calls.find(
      (c) => c.kind === 'from' && c.table === 'agency_jobs' && c.ops.some((op) => op[0] === 'gte' && op[1] === 'created_at'),
    )
    assert.ok(todayQuery, 'expected a created_at query for today')
    assert.equal(todayQuery.ops.find((op) => op[0] === 'gte' && op[1] === 'created_at')[2], expected)
  })

  test('the owner sees the 30-day revenue', async () => {
    seed({ owned: [{ id: AGENCY, status: 'approved' }] })
    const body = await snapshot()
    assert.equal(body.summary.thirtyDayRevenue, 15000)
    assert.equal(body.summary.thirtyDayJobs, 2)
  })

  test('finance staff see the 30-day revenue', async () => {
    seed({ memberships: [{ agency_id: AGENCY, scope: 'finance' }] })
    const body = await snapshot()
    assert.equal(body.summary.thirtyDayRevenue, 15000)
  })

  for (const scope of ['viewer', 'dispatcher', 'fleet_manager']) {
    test(`${scope} staff get no revenue figure, only the job count`, async () => {
      seed({ memberships: [{ agency_id: AGENCY, scope }] })
      const body = await snapshot()
      assert.equal(body.summary.thirtyDayRevenue, null)
      assert.equal(body.summary.thirtyDayJobs, 2)
    })
  }
})
