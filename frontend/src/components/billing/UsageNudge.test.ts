import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import UsageNudge, { pickUsageNudge } from './UsageNudge'
import { parseEntitlement, type Entitlement } from '../../lib/billingState'
import { SUPPORT_EMAIL } from '../../config/support'

const ent = (over: Record<string, unknown> = {}): Entitlement =>
  parseEntitlement({
    ok: true, agency_id: 'a', status: 'active', plan_tier: 'starter', period_end: '2027-01-31T00:00:00Z',
    can_write: true, can_dispatch: true,
    limits: { trucks: 100, staff: 100, drivers: 100, orders_month: 100 },
    usage: { trucks: 1, staff: 1, drivers: 1, orders_month: 1 },
    ...over,
  })

const html = (e: Entitlement | undefined, loading = false, isError = false) =>
  renderToStaticMarkup(createElement(UsageNudge, { entitlement: e, loading, isError }))

describe('UsageNudge visibility', () => {
  it('is hidden below 80% usage', () => {
    expect(html(ent({ usage: { trucks: 79, staff: 1, drivers: 1, orders_month: 1 } }))).toBe('')
  })
  it('shows at exactly 80% and at 99%', () => {
    expect(html(ent({ usage: { trucks: 80, staff: 1, drivers: 1, orders_month: 1 } }))).toContain('You have used 80 of 100 trucks')
    expect(html(ent({ usage: { trucks: 99, staff: 1, drivers: 1, orders_month: 1 } }))).toContain('You have used 99 of 100 trucks')
  })
  it('is hidden at 100% (LimitPrompt and UsageBars own that case)', () => {
    expect(html(ent({ usage: { trucks: 100, staff: 1, drivers: 1, orders_month: 1 } }))).toBe('')
  })
  it('is hidden when limits are null, unlimited or zero', () => {
    const e = ent({
      limits: { trucks: null, staff: -1, drivers: 0, orders_month: 100 },
      usage: { trucks: 99, staff: 99, drivers: 0, orders_month: 1 },
    })
    expect(html(e)).toBe('')
  })
  it('is hidden while loading, on error, without an entitlement, and for an entitlement that is not ok', () => {
    const loaded = ent({ usage: { trucks: 90, staff: 1, drivers: 1, orders_month: 1 } })
    expect(html(loaded, true, false)).toBe('')
    expect(html(loaded, false, true)).toBe('')
    expect(html(undefined, false, false)).toBe('')
    expect(html(ent({ ok: false, usage: { trucks: 90, staff: 1, drivers: 1, orders_month: 1 } }))).toBe('')
  })
})

describe('UsageNudge content', () => {
  it('is one calm status line in the trial banner amber style with the exact numbers', () => {
    const h = html(ent({ limits: { trucks: 10, staff: 100, drivers: 100, orders_month: 100 }, usage: { trucks: 9, staff: 1, drivers: 1, orders_month: 1 } }))
    expect(h).toContain('role="status"')
    expect(h).toContain('border-amber-300')
    expect(h).toContain('You have used 9 of 10 trucks. Plan limits stop new trucks at 10.')
  })
  it('offers the support email and never a payment button', () => {
    const h = html(ent({ usage: { trucks: 90, staff: 1, drivers: 1, orders_month: 1 } }))
    expect(h).toContain(`href="mailto:${SUPPORT_EMAIL}"`)
    expect(h).toContain('Ask us about a bigger plan.')
    expect(h).not.toMatch(/Pay now|Upgrade plan|Choose a plan|Renew/)
    expect(h).not.toContain('<button')
  })
  it('names the most-used resource when several qualify', () => {
    const e = ent({
      limits: { trucks: 10, staff: 100, drivers: 20, orders_month: 50 },
      usage: { trucks: 9, staff: 1, drivers: 17, orders_month: 40 },
    })
    // trucks 90%, drivers 85%, orders this month 80% — trucks wins.
    expect(pickUsageNudge(e)?.key).toBe('trucks')
    const h = html(e)
    expect(h).toContain('You have used 9 of 10 trucks.')
    expect(h).not.toContain('drivers')
    expect(h).not.toContain('orders')
  })
})
