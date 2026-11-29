import type { Entitlement, UsageKey } from '../../lib/billingState'
import { SUPPORT_EMAIL } from '../../config/support'

/** In-sentence labels; the usage-table labels in billingState are card headings. */
const NUDGE_LABELS: ReadonlyArray<{ key: UsageKey; label: string }> = [
  { key: 'trucks', label: 'trucks' },
  { key: 'staff', label: 'staff seats' },
  { key: 'drivers', label: 'drivers' },
  { key: 'orders_month', label: 'orders this month' },
]

export interface UsageNudgeInfo {
  key: UsageKey
  label: string
  used: number
  limit: number
}

/**
 * The single most-used resource at 80–99% of a finite plan limit, or null.
 * A null limit (server reported none), -1 (unlimited on enterprise plans) and a
 * zero limit never qualify, and 100% is left to LimitPrompt/UsageBars. Integer
 * cross-multiplication keeps the threshold and the comparison exact.
 */
export function pickUsageNudge(entitlement: Entitlement): UsageNudgeInfo | null {
  let best: UsageNudgeInfo | null = null
  for (const { key, label } of NUDGE_LABELS) {
    const used = entitlement.usage[key]
    const limit = entitlement.limits[key]
    if (limit === null || limit <= 0) continue
    if (used >= limit) continue
    if (used * 5 < limit * 4) continue // below 80%
    if (best && used * best.limit <= best.used * limit) continue // a more-used resource wins; ties keep the earlier row
    best = { key, label, used, limit }
  }
  return best
}

interface Props {
  /** Loaded entitlement; undefined while loading, on an RPC error, or for non-agency users. */
  entitlement: Entitlement | undefined
  loading: boolean
  isError: boolean
}

/**
 * One calm amber line (role="status", the trial banner's style) when a metered
 * resource approaches its plan limit. Mounted by BillingGateProvider in the
 * agency layout, next to the billing banner. No payment button while payments
 * are not live in the pilot: support is email only (SUPPORT_EMAIL).
 */
export default function UsageNudge({ entitlement, loading, isError }: Props) {
  if (loading || isError || !entitlement?.ok) return null
  const nudge = pickUsageNudge(entitlement)
  if (!nudge) return null
  return (
    <div className="px-4 pt-4 md:px-8 md:pt-6" data-testid="usage-nudge">
      <div
        role="status"
        className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-amber-900 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-100"
      >
        <p className="text-sm font-medium">
          You have used {nudge.used} of {nudge.limit} {nudge.label}. Plan limits stop new {nudge.label} at {nudge.limit}.{' '}
          <a href={`mailto:${SUPPORT_EMAIL}`} className="underline underline-offset-2">
            Ask us about a bigger plan.
          </a>
        </p>
      </div>
    </div>
  )
}
