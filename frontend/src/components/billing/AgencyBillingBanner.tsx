import { Clock } from 'lucide-react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import BillingBanner from './BillingBanner'
import { useBillingGate } from './BillingGate'

/** Pages where the trial banner always shows in full. */
const BILLING_PATHS = ['/agency/billing', '/subscription']

/** #133: in the last days of the trial the full banner shows on phones too. */
const TRIAL_FULL_BANNER_DAYS = 3

/**
 * Shared banner for the agency layout (mounted once). Renders nothing while
 * loading, when the RPC errors, or for status none/active: no flash, no break.
 *
 * #133: on phones (below md) a trial with more than 3 days left shows one
 * short line with a "Choose a plan" link instead of the full card, so the
 * page content starts higher. Billing pages and the last 3 days keep the
 * full banner on every screen size. Past due, grace and expired are unchanged.
 */
export default function AgencyBillingBanner() {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const { view, loading } = useBillingGate()
  if (loading || !view || !view.banner) return null

  const full = <BillingBanner view={view} onAction={() => navigate('/subscription')} />
  const compactOnPhone =
    view.banner === 'trial' &&
    !BILLING_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`)) &&
    (view.daysLeft === null || view.daysLeft > TRIAL_FULL_BANNER_DAYS)

  if (!compactOnPhone) {
    return (
      <div className="px-4 pt-4 md:px-8 md:pt-6" data-testid="agency-billing-banner">
        {full}
      </div>
    )
  }

  const days = view.daysLeft
  return (
    <div className="px-4 pt-3 md:px-8 md:pt-6" data-testid="agency-billing-banner">
      <p
        data-testid="agency-billing-banner-compact"
        className="flex items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 md:hidden dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-100"
      >
        <Clock className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">
          {days !== null ? `Free trial: ${days} ${days === 1 ? 'day' : 'days'} left` : 'Free trial'}
        </span>
        <Link to="/subscription" className="shrink-0 font-semibold underline underline-offset-2 hover:no-underline focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 rounded">
          Choose a plan
        </Link>
      </p>
      <div className="hidden md:block" data-testid="agency-billing-banner-full">{full}</div>
    </div>
  )
}
