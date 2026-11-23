// gstDue on the agency Earnings summary: the platform seller is not GST-registered and freight
// GST is the agency's own business, so agency-portal-billing must always report gstDue: 0 even
// when the month total is non-zero (it previously invented Math.round(thisMonth * 0.05)).
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { loadFunction } from './run.mjs'

const ENV = {
  SUPABASE_URL: 'http://db.test',
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-key',
}
const AGENCY = 'A'

const handle = await loadFunction('agency-portal-billing')

// Owner-of-agency auth seed (same shape as agency-portal-scopes.test.mjs) plus agency_jobs rows
// keyed by query shape: gte = month totals, in = pending, order = delivered job list, plain eq = total paid.
function seed({ month = [], pendingRows = [], paid = [], delivered = [] } = {}) {
  handle.reset({ env: ENV, fetch: null })
  handle.fake
    .onGetUser(() => ({ data: { user: { id: 'user-1' } }, error: null }))
    .onFrom('transport_agencies', (rec) => {
      if (rec.ops.some((op) => op[0] === 'in')) {
        const ids = rec.ops.find((op) => op[0] === 'in')[2]
        return { data: [{ id: AGENCY, status: 'approved' }].filter((row) => ids.includes(row.id)), error: null }
      }
      if (rec.ops.some((op) => op[0] === 'eq' && op[1] === 'user_id')) {
        return { data: [{ id: AGENCY, status: 'approved' }], error: null }
      }
      return { data: { id: AGENCY, company_name: 'Test Agency', status: 'approved' }, error: null }
    })
    .onFrom('agency_memberships', () => ({ data: [], error: null }))
    .onFrom('agency_jobs', (rec) => {
      if (rec.ops.some((op) => op[0] === 'gte')) return { data: month, error: null }
      if (rec.ops.some((op) => op[0] === 'in')) return { data: pendingRows, error: null }
      if (rec.ops.some((op) => op[0] === 'order')) return { data: delivered, error: null }
      return { data: paid, error: null }
    })
}

async function callList(seedArgs) {
  seed(seedArgs)
  const res = await handle.call('http://edge.test/agency-portal-billing', {
    method: 'POST',
    body: JSON.stringify({ action: 'list' }),
    headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
  })
  assert.equal(res.status, 200)
  return res.json()
}

describe('agency-portal-billing gstDue', () => {
  test('gstDue is 0 even when the month total is non-zero', async () => {
    // 12000 + 350.5 = 12350.5; the old 5% formula would have reported 618.
    const body = await callList({ month: [{ fare: 12000 }, { fare: 350.5 }] })
    assert.equal(body.summary.thisMonth, 12350.5)
    assert.equal(body.summary.gstDue, 0)
  })

  test('gstDue is 0 for a large month total and the other sums are unaffected', async () => {
    // 500000 * 0.05 would have reported 25000.
    const body = await callList({
      month: [{ fare: 500000 }],
      pendingRows: [{ fare: 1500 }, { fare: 250 }],
      paid: [{ fare: 900000 }],
    })
    assert.equal(body.summary.thisMonth, 500000)
    assert.equal(body.summary.pending, 1750)
    assert.equal(body.summary.totalPaid, 900000)
    assert.equal(body.summary.gstDue, 0)
  })

  test('delivered jobs are still listed with unwrapped shipment fields', async () => {
    const body = await callList({
      delivered: [
        {
          id: 'J1',
          fare: 4321,
          updated_at: '2026-11-02T10:00:00Z',
          shipments: { origin: 'Pune', destination: 'Delhi', shipment_id: 'SHP-9' },
        },
      ],
    })
    assert.equal(body.jobs.length, 1)
    assert.equal(body.jobs[0].fare, 4321)
    assert.equal(body.jobs[0].origin, 'Pune')
    assert.equal(body.jobs[0].destination, 'Delhi')
    assert.equal(body.jobs[0].shipment_id, 'SHP-9')
  })
})
