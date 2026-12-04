import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Download, ShieldAlert } from 'lucide-react'
import toast from 'react-hot-toast'
import { logger } from '../utils/logger'
import { toUserFacingErrorMessage } from '../utils/userFacingError'
import { agencyProfitabilityApi, PROFITABILITY_MAX_DAYS, type ProfitabilityResult } from '../services/agencyProfitabilityApi'
import { downloadAccountingFile } from '../components/accounting/AccountingExportMenu'
import { formatPaise } from '../lib/rupees'
import {
  TRUCK_COST_KEYS,
  TRUCK_COST_LABEL,
  formatKm,
  formatMoney,
  formatPercent,
  formatPerKm,
  marginPerKmPaise,
  marginPercent,
  profitabilityWarnings,
  sortTrucks,
  truckProfitabilityCsv,
  type ProfitabilityReport,
  type SortDir,
  type SortKey,
} from '../lib/reports/truckProfitability'

// Truck profitability (issue #71): accrual basis, invoices by issue date (India time), revenue ex-GST,
// direct truck costs from expenses, tyres, closed payroll trip pay and vendor bills. The database
// computes every figure (agency_truck_profitability); this page shows them, sorts them and exports CSV.

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900'
const INPUT = `mt-1 w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 disabled:opacity-60 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100 ${FOCUS_RING}`
const SECONDARY_BUTTON = `min-h-[44px] rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-600 dark:text-slate-100 dark:hover:bg-slate-800 ${FOCUS_RING}`
const CARD = 'rounded-2xl border border-slate-200 bg-white p-4 space-y-3 dark:border-slate-700 dark:bg-slate-900'
const SCROLL_REGION = 'relative w-full max-w-full overflow-x-auto'
const TH = 'px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300'
const TD = 'px-3 py-2 text-sm text-slate-800 dark:text-slate-100 whitespace-nowrap'
const TD_NUM = `${TD} text-right tabular-nums`

const DENIAL_MESSAGES = new Set(['Agency approval is required.', 'Your access scope does not allow this action.', 'Sign-in is required.'])
const LOAD_FAILED = 'Could not load the profitability report. Check your connection and try again.'
const REFUSAL_TEXT: Record<'invalid_range' | 'range_too_large', string> = {
  invalid_range: 'The start date must be on or before the end date.',
  range_too_large: `Choose a period of ${PROFITABILITY_MAX_DAYS} days or fewer.`,
}

type Period = { from: string; to: string }
type Snapshot = { range: Period; report: ProfitabilityReport }

/** Today's calendar day in India, as YYYY-MM-DD. */
function todayIso(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
}

/** The default period: the current calendar month to date (India). */
function initialPeriod(): Period {
  const t = todayIso()
  return { from: `${t.slice(0, 8)}01`, to: t }
}

/** Whole days from `from` to `to`, inclusive of both ends. Non-ISO input yields NaN. */
function inclusiveDays(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1
}

function downloadCsv(filename: string, content: string): void {
  downloadAccountingFile({ filename, mimeType: 'text/csv;charset=utf-8', content })
  toast.success(`Downloaded ${filename}`)
}

const EXPENSE_LABEL: Record<string, string> = {
  fuel: 'Fuel',
  toll: 'Toll',
  maintenance: 'Maintenance',
  driver_allowance: 'Driver allowance',
  insurance: 'Insurance',
  permit: 'Permit',
  other: 'Other',
}

function SummaryCard({ label, value, hint, testId }: { label: string; value: string; hint?: string; testId: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-800" data-testid={testId}>
      <dt className="text-xs font-medium text-slate-600 dark:text-slate-300">{label}</dt>
      <dd className="mt-1 text-base font-bold tabular-nums text-slate-900 dark:text-slate-100">{value}</dd>
      {hint && <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">{hint}</p>}
    </div>
  )
}

export default function AgencyProfitabilityPage() {
  useEffect(() => {
    document.title = 'Truck profitability - TruckOpti'
  }, [])

  const today = useMemo(() => todayIso(), [])
  const [from, setFrom] = useState(() => initialPeriod().from)
  const [to, setTo] = useState(() => initialPeriod().to)
  // The period the user last asked for with Apply (or the mount default).
  const [requested, setRequested] = useState<Period>(initialPeriod)
  // Report and the period it was loaded for, published together. A failed or superseded request never
  // touches this, so a table never shows one period's figures under another period.
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [denied, setDenied] = useState(false)
  const [periodError, setPeriodError] = useState<string | null>(null)
  const [sort, setSort] = useState<{ key: SortKey; dir: SortDir }>({ key: 'margin', dir: 'desc' })
  const requestSeq = useRef(0)

  const load = useCallback(async (period: Period) => {
    const seq = ++requestSeq.current
    try {
      setError(null)
      const result: ProfitabilityResult = await agencyProfitabilityApi.getReport(period.from, period.to)
      if (seq !== requestSeq.current) return
      if (result.ok === false) {
        setPeriodError(REFUSAL_TEXT[result.error])
        setLoading(false)
        return
      }
      setPeriodError(null)
      setSnapshot({ range: period, report: result.report })
      setDenied(false)
    } catch (err) {
      if (seq !== requestSeq.current) return
      logger.error('[AgencyProfitabilityPage] load failed:', err)
      const message = toUserFacingErrorMessage(err, LOAD_FAILED)
      if (DENIAL_MESSAGES.has(message)) setDenied(true)
      else setError(LOAD_FAILED)
    } finally {
      if (seq === requestSeq.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    load(requested)
    // The period reloads through Apply; `requested` here is only the mount default.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load])

  const applyPeriod = () => {
    if (!from || !to || from > to) {
      setPeriodError(REFUSAL_TEXT.invalid_range)
      return
    }
    if (inclusiveDays(from, to) > PROFITABILITY_MAX_DAYS) {
      setPeriodError(REFUSAL_TEXT.range_too_large)
      return
    }
    setPeriodError(null)
    const next: Period = { from, to }
    setRequested(next)
    setLoading(true)
    load(next)
  }

  const report = snapshot?.report ?? null
  const appliedRange: Period = snapshot?.range ?? requested
  const rangeStem = `${appliedRange.from}-to-${appliedRange.to}`
  // Downloads stay off while a newer period is loading or has failed, so a file never mixes periods.
  const csvReady = snapshot !== null && !loading && error === null && snapshot.range.from === requested.from && snapshot.range.to === requested.to

  const sortedTrucks = useMemo(() => (report ? sortTrucks(report.trucks, sort.key, sort.dir) : []), [report, sort])
  const warnings = useMemo(() => (report ? profitabilityWarnings(report.gaps) : []), [report])

  const toggleSort = (key: SortKey) => {
    setSort((prev) => {
      if (prev.key === key) return { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
      return { key, dir: key === 'rc' ? 'asc' : 'desc' }
    })
  }

  const ariaSort = (key: SortKey): 'ascending' | 'descending' | 'none' =>
    sort.key === key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'

  const sortButton = (key: SortKey, label: string) => (
    <button
      type="button"
      onClick={() => toggleSort(key)}
      className={`inline-flex min-h-[44px] items-center gap-1 rounded-lg px-1 font-semibold ${FOCUS_RING}`}
      data-testid={`profitability-sort-${key}`}
    >
      {label}
      <span aria-hidden="true">{sort.key === key ? (sort.dir === 'asc' ? '▲' : '▼') : ''}</span>
    </button>
  )

  if (denied) {
    return (
      <div className="p-4 md:p-8 max-w-2xl mx-auto" data-testid="profitability-denied">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-center dark:border-amber-800 dark:bg-amber-950">
          <ShieldAlert className="mx-auto text-amber-700 dark:text-amber-300" size={32} aria-hidden="true" />
          <h1 className="mt-3 text-lg font-bold text-slate-900 dark:text-slate-100">You do not have access to truck profitability</h1>
          <p className="mt-1 text-sm text-slate-700 dark:text-slate-300">Finance staff and the agency owner can open this report. Ask the agency owner for finance access.</p>
        </div>
      </div>
    )
  }

  const totals = report?.totals
  const agencyCost = report?.agencyLevel.totalPaise ?? 0
  const truckMarginPct = totals ? marginPercent(totals.truckMarginPaise, totals.truckRevenuePaise) : null

  return (
    <div className="p-4 md:p-8 space-y-6 max-w-2xl md:max-w-6xl mx-auto">
      <div>
        <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">Truck profitability</h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          Revenue less direct truck costs, per truck, with agency level costs below. Accrual basis: invoices by issue date (India time), revenue
          excluding GST. TDS is not a cost. Cash collected is shown for information only.
        </p>
      </div>

      {error && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => {
              setLoading(true)
              load(requested)
            }}
            className={`min-h-[44px] rounded-xl border border-red-300 px-4 font-semibold dark:border-red-700 ${FOCUS_RING}`}
          >
            Try again
          </button>
        </div>
      )}

      <section aria-labelledby="profitability-period-heading" className={CARD}>
        <h2 id="profitability-period-heading" className="text-base font-bold text-slate-900 dark:text-slate-100">
          Period
        </h2>
        <p className="text-xs text-slate-600 dark:text-slate-400">Up to {PROFITABILITY_MAX_DAYS} days, both dates included.</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 sm:items-end">
          <div>
            <label htmlFor="profitability-from" className="block text-sm font-medium text-slate-800 dark:text-slate-200">
              From
            </label>
            <input id="profitability-from" type="date" value={from} max={today} onChange={(e) => setFrom(e.target.value)} className={INPUT} />
          </div>
          <div>
            <label htmlFor="profitability-to" className="block text-sm font-medium text-slate-800 dark:text-slate-200">
              To
            </label>
            <input id="profitability-to" type="date" value={to} max={today} onChange={(e) => setTo(e.target.value)} className={INPUT} />
          </div>
          <button type="button" onClick={applyPeriod} className={SECONDARY_BUTTON}>
            Apply period
          </button>
        </div>
        {periodError && (
          <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200">
            {periodError}
          </p>
        )}
      </section>

      {loading && !report && (
        <p role="status" className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
          Loading profitability for {requested.from} to {requested.to}...
        </p>
      )}

      {!report && !loading && !error && (
        <p className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
          No report for this period yet. Choose a period and apply it.
        </p>
      )}

      {report && totals && (
        <>
          <section aria-labelledby="profitability-warnings-heading" className={CARD} data-testid="profitability-warnings">
            <h2 id="profitability-warnings-heading" className="text-base font-bold text-slate-900 dark:text-slate-100">
              Before you rely on these numbers
            </h2>
            {warnings.length === 0 ? (
              <p className="text-sm text-slate-700 dark:text-slate-300">Every invoice, expense, payroll period and bill in this period is attributed.</p>
            ) : (
              <ul className="list-disc space-y-1 pl-5 text-sm text-amber-900 dark:text-amber-200">
                {warnings.map((w) => (
                  <li key={w.key} data-testid={`profitability-warning-${w.key}`}>
                    {w.message}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="profitability-summary-heading" className={CARD}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 id="profitability-summary-heading" className="text-base font-bold text-slate-900 dark:text-slate-100">
                  Summary, {appliedRange.from} to {appliedRange.to}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => downloadCsv(`truck-profitability-${rangeStem}.csv`, truckProfitabilityCsv(report))}
                disabled={!csvReady}
                data-testid="profitability-csv"
                className={`inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-800 disabled:opacity-60 dark:border-slate-600 dark:text-slate-100 ${FOCUS_RING}`}
              >
                <Download size={16} aria-hidden="true" />
                Download CSV
              </button>
            </div>
            {!csvReady && <p className="text-xs text-slate-600 dark:text-slate-400">Downloads turn on once the selected period has loaded.</p>}
            <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <SummaryCard label="Truck revenue" value={formatMoney(totals.truckRevenuePaise)} testId="profitability-revenue" />
              <SummaryCard label="Direct truck cost" value={formatMoney(totals.directCostPaise)} testId="profitability-direct" />
              <SummaryCard
                label="Truck margin"
                value={formatMoney(totals.truckMarginPaise)}
                hint={`Margin ${formatPercent(truckMarginPct)} of truck revenue`}
                testId="profitability-margin"
              />
              <SummaryCard label="Unattributed revenue" value={formatMoney(report.unattributed.revenuePaise)} testId="profitability-unattributed" />
              <SummaryCard label="Agency level costs" value={formatMoney(agencyCost)} hint="Not allocated to any truck" testId="profitability-agency-cost" />
              <SummaryCard label="Net margin" value={formatMoney(totals.netMarginPaise)} hint="After unattributed revenue and agency costs" testId="profitability-net" />
              <SummaryCard label="Km run" value={formatKm(totals.distanceKm > 0 ? totals.distanceKm : null)} hint="Delivered jobs completed in range" testId="profitability-km" />
              <SummaryCard label="Cash collected" value={formatMoney(totals.cashCollectedPaise)} hint="Information only, not in margin" testId="profitability-cash" />
            </dl>
          </section>

          <section aria-labelledby="profitability-trucks-heading" className={CARD}>
            <h2 id="profitability-trucks-heading" className="text-base font-bold text-slate-900 dark:text-slate-100">
              Per truck
            </h2>
            {report.trucks.length === 0 ? (
              <p className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200" data-testid="profitability-empty">
                No trucks yet. Add a truck on the Fleet page to see its profitability.
              </p>
            ) : (
              <div className={SCROLL_REGION}>
                <table className="min-w-full divide-y divide-slate-200 dark:divide-slate-700" data-testid="profitability-table">
                  <caption className="sr-only">
                    Revenue, direct cost, margin and margin per km for each truck, {appliedRange.from} to {appliedRange.to}. Use the column buttons to sort.
                  </caption>
                  <thead className="bg-slate-50 dark:bg-slate-800">
                    <tr>
                      <th scope="col" className={TH} aria-sort={ariaSort('rc')}>{sortButton('rc', 'Truck')}</th>
                      <th scope="col" className={TH} aria-sort={ariaSort('revenue')}>{sortButton('revenue', 'Revenue')}</th>
                      <th scope="col" className={TH} aria-sort={ariaSort('directCost')}>{sortButton('directCost', 'Direct cost')}</th>
                      <th scope="col" className={TH} aria-sort={ariaSort('margin')}>{sortButton('margin', 'Margin')}</th>
                      <th scope="col" className={TH} aria-sort={ariaSort('marginPct')}>{sortButton('marginPct', 'Margin %')}</th>
                      <th scope="col" className={TH}>Km</th>
                      <th scope="col" className={TH} aria-sort={ariaSort('perKm')}>{sortButton('perKm', 'Margin per km')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white dark:divide-slate-800 dark:bg-slate-900">
                    {sortedTrucks.map((t) => {
                      const pct = marginPercent(t.marginPaise, t.revenuePaise)
                      const perKm = marginPerKmPaise(t.marginPaise, t.distanceKm)
                      return (
                        <tr key={t.truckId} data-testid={`profitability-row-${t.rcNumber}`}>
                          <th scope="row" className={`${TD} text-left font-semibold`}>
                            {t.rcNumber}
                            <span className="block text-xs font-normal text-slate-600 dark:text-slate-400">{t.vehicleType}</span>
                          </th>
                          <td className={TD_NUM}>{formatMoney(t.revenuePaise)}</td>
                          <td className={TD_NUM}>{formatMoney(t.directCostPaise)}</td>
                          <td className={`${TD_NUM} ${t.marginPaise < 0 ? 'text-red-700 dark:text-red-300' : ''}`}>{formatMoney(t.marginPaise)}</td>
                          <td className={TD_NUM}>{formatPercent(pct)}</td>
                          <td className={TD_NUM}>{formatKm(t.distanceKm)}</td>
                          <td className={TD_NUM}>{formatPerKm(perKm)}</td>
                        </tr>
                      )
                    })}
                    <tr className="bg-slate-50 dark:bg-slate-800" data-testid="profitability-row-unattributed">
                      <th scope="row" className={`${TD} text-left font-semibold`}>
                        Unattributed
                        <span className="block text-xs font-normal text-slate-600 dark:text-slate-400">Revenue not linked to a truck</span>
                      </th>
                      <td className={TD_NUM}>{formatMoney(report.unattributed.revenuePaise)}</td>
                      <td className={TD_NUM}>{formatMoney(0)}</td>
                      <td className={TD_NUM}>{formatMoney(report.unattributed.revenuePaise)}</td>
                      <td className={TD_NUM}>{formatPercent(null)}</td>
                      <td className={TD_NUM}>{formatKm(null)}</td>
                      <td className={TD_NUM}>{formatPerKm(null)}</td>
                    </tr>
                    <tr className="bg-slate-100 font-semibold dark:bg-slate-800" data-testid="profitability-row-total">
                      <th scope="row" className={`${TD} text-left`}>
                        Total trucks
                      </th>
                      <td className={TD_NUM}>{formatMoney(totals.truckRevenuePaise)}</td>
                      <td className={TD_NUM}>{formatMoney(totals.directCostPaise)}</td>
                      <td className={TD_NUM}>{formatMoney(totals.truckMarginPaise)}</td>
                      <td className={TD_NUM}>{formatPercent(truckMarginPct)}</td>
                      <td className={TD_NUM}>{formatKm(totals.distanceKm > 0 ? totals.distanceKm : null)}</td>
                      <td className={TD_NUM}>{formatPerKm(marginPerKmPaise(totals.truckMarginPaise, totals.distanceKm > 0 ? totals.distanceKm : null))}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {report.trucks.length > 0 && (
            <section aria-labelledby="profitability-breakdown-heading" className={CARD}>
              <h2 id="profitability-breakdown-heading" className="text-base font-bold text-slate-900 dark:text-slate-100">
                Direct cost breakdown
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Fuel counts from fuel expenses only. Tyres are charged on the date they were first fitted.
              </p>
              <div className={SCROLL_REGION}>
                <table className="min-w-full divide-y divide-slate-200 dark:divide-slate-700" data-testid="profitability-breakdown">
                  <caption className="sr-only">Direct cost by category for each truck, {appliedRange.from} to {appliedRange.to}</caption>
                  <thead className="bg-slate-50 dark:bg-slate-800">
                    <tr>
                      <th scope="col" className={TH}>Truck</th>
                      {TRUCK_COST_KEYS.map((k) => (
                        <th scope="col" className={TH} key={k}>
                          {TRUCK_COST_LABEL[k]}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white dark:divide-slate-800 dark:bg-slate-900">
                    {sortedTrucks.map((t) => (
                      <tr key={t.truckId}>
                        <th scope="row" className={`${TD} text-left font-semibold`}>
                          {t.rcNumber}
                        </th>
                        {TRUCK_COST_KEYS.map((k) => (
                          <td className={TD_NUM} key={k}>
                            {formatMoney(t.costs[k])}
                            {k === 'fuel' && t.fuelOverlap && (
                              <span className="ml-1 text-xs text-amber-800 dark:text-amber-300" title="Fuel logs also exist for this truck. Only fuel expenses are costed.">
                                (check fuel logs)
                              </span>
                            )}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          <section aria-labelledby="profitability-agency-heading" className={CARD}>
            <h2 id="profitability-agency-heading" className="text-base font-bold text-slate-900 dark:text-slate-100">
              Agency level costs
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400">These are not allocated to a truck, so they sit below the truck rows.</p>
            <dl className="divide-y divide-slate-100 text-sm dark:divide-slate-800" data-testid="profitability-agency-list">
              {Object.entries(report.agencyLevel.expenseByCategory)
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([category, paise]) => (
                  <div key={category} className="flex justify-between gap-3 py-2">
                    <dt className="text-slate-700 dark:text-slate-300">Expense without a truck: {EXPENSE_LABEL[category] ?? category}</dt>
                    <dd className="tabular-nums text-slate-900 dark:text-slate-100">{formatPaise(paise)}</dd>
                  </div>
                ))}
              <div className="flex justify-between gap-3 py-2">
                <dt className="text-slate-700 dark:text-slate-300">Closed payroll base pay</dt>
                <dd className="tabular-nums text-slate-900 dark:text-slate-100">{formatMoney(report.agencyLevel.basePayPaise)}</dd>
              </div>
              <div className="flex justify-between gap-3 py-2">
                <dt className="text-slate-700 dark:text-slate-300">Driver trip pay on a job with no truck</dt>
                <dd className="tabular-nums text-slate-900 dark:text-slate-100">{formatMoney(report.agencyLevel.driverTripPayUnassignedPaise)}</dd>
              </div>
              <div className="flex justify-between gap-3 py-2">
                <dt className="text-slate-700 dark:text-slate-300">Hired vendor bills with no truck</dt>
                <dd className="tabular-nums text-slate-900 dark:text-slate-100">{formatMoney(report.agencyLevel.hiredVendorUnassignedPaise)}</dd>
              </div>
              <div className="flex justify-between gap-3 py-2 font-semibold">
                <dt className="text-slate-900 dark:text-slate-100">Agency level total</dt>
                <dd className="tabular-nums text-slate-900 dark:text-slate-100">{formatMoney(agencyCost)}</dd>
              </div>
            </dl>
          </section>
        </>
      )}
    </div>
  )
}
