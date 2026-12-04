import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { Download, RefreshCw, ShieldAlert } from 'lucide-react'
import toast from 'react-hot-toast'
import { logger } from '../utils/logger'
import { toUserFacingErrorMessage } from '../utils/userFacingError'
import { agencyFleetCareApi, type FuelLogRow, type TruckRow, type TyreEventRow, type TyreRow } from '../services/agencyFleetCareApi'
import { agencyExpensesApi, type ExpenseRow } from '../services/agencyExpensesApi'
import { agencyInvoicesApi, type InvoiceClient, type InvoiceRow } from '../services/agencyInvoicesApi'
import { downloadAccountingFile } from '../components/accounting/AccountingExportMenu'
import { formatRupees } from '../lib/fleetCare'
import { formatPaise } from '../lib/rupees'
import { truckCostReport, truckCostReportCsv } from '../lib/reports/truckCostReport'
import { fuelEfficiencyReport, fuelEfficiencyReportCsv } from '../lib/reports/fuelEfficiencyReport'
import { tyreReport, tyreReportCsv } from '../lib/reports/tyreReport'
import { expenseSummaryReport, expenseSummaryCsv } from '../lib/reports/expenseSummaryReport'
import { AGE_BUCKETS, OUTSTANDING_HEADERS, outstandingReport, outstandingReportCsv } from '../lib/reports/outstandingReport'

// Reports page: four read-only tables over the data the Fuel, Fleet and Expenses pages already
// maintain. Everything is computed client-side through the pure functions in lib/reports (which
// never throw and never touch the network); only the lists themselves are fetched here. CSV
// downloads reuse the accounting export's blob download.

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900'
const INPUT = `mt-1 w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm text-slate-900 disabled:opacity-60 ${FOCUS_RING}`
const SECONDARY_BUTTON = `min-h-[44px] rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-800 disabled:opacity-60 ${FOCUS_RING}`
const CARD = 'rounded-2xl border border-slate-200 bg-white p-4 space-y-3'
const SCROLL_REGION = 'relative w-full max-w-full overflow-x-auto'

const DENIAL_MESSAGES = new Set(['Agency approval is required.', 'Your access scope does not allow this action.', 'Sign-in is required.'])
// Shown for any read failure that is not a real refusal, so a network or server error never reads as a role problem.
const LOAD_FAILED = 'Could not load reports. Check your connection and try again.'

const DEFAULT_RANGE_DAYS = 90

type Tab = 'truckCost' | 'fuel' | 'tyres' | 'expenseSummary' | 'outstanding'
const TABS: { id: Tab; label: string }[] = [
  { id: 'truckCost', label: 'Truck cost' },
  { id: 'fuel', label: 'Fuel efficiency' },
  { id: 'tyres', label: 'Tyres' },
  { id: 'expenseSummary', label: 'Expense summary' },
  { id: 'outstanding', label: 'Outstanding and ageing' },
]

const CATEGORY_LABEL: Record<string, string> = {
  fuel: 'Fuel',
  toll: 'Toll',
  maintenance: 'Maintenance',
  driver_allowance: 'Driver allowance',
  insurance: 'Insurance',
  permit: 'Permit',
  other: 'Other',
  fuel_log: 'Fuel page fills',
}

/** Today's calendar day in India, as YYYY-MM-DD. */
function todayIso(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
}

/** A calendar day `days` before an ISO day, as YYYY-MM-DD. */
function isoMinusDays(iso: string, days: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10)
}

type Period = { from: string; to: string }
type Lists = {
  trucks: TruckRow[]
  fuelLogs: FuelLogRow[]
  tyres: TyreRow[]
  tyreEvents: TyreEventRow[]
  expenses: ExpenseRow[]
  invoices: InvoiceRow[]
  clients: InvoiceClient[]
}
/** The lists that were loaded for one period. Only ever replaced as a whole. */
type Snapshot = Lists & { range: Period }
const NO_LISTS: Lists = { trucks: [], fuelLogs: [], tyres: [], tyreEvents: [], expenses: [], invoices: [], clients: [] }

const PERIOD_NOT_READY = 'Downloads turn on once the selected period has loaded.'

/** The default period: the last DEFAULT_RANGE_DAYS days up to today (India). */
function initialPeriod(): Period {
  const t = todayIso()
  return { from: isoMinusDays(t, DEFAULT_RANGE_DAYS - 1), to: t }
}

/** Saves report text as a CSV download through the same mechanism the accounting export uses. */
function downloadCsv(filename: string, content: string): void {
  downloadAccountingFile({ filename, mimeType: 'text/csv;charset=utf-8', content })
  toast.success(`Downloaded ${filename}`)
}

function FormError({ message }: { message: string | null }) {
  if (!message) return null
  return (
    <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">
      {message}
    </p>
  )
}

function Empty({ testId, children }: { testId: string; children: string }) {
  return (
    <p data-testid={testId} className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
      {children}
    </p>
  )
}

function DownloadCsvButton({
  testId,
  disabled,
  reason,
  onClick,
}: {
  testId: string
  disabled: boolean
  reason: string
  onClick: () => void
}) {
  return (
    <div className="relative">
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        data-testid={testId}
        className={`inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-800 disabled:opacity-60 ${FOCUS_RING}`}
      >
        <Download size={16} aria-hidden="true" /> Download CSV
      </button>
      {disabled && <p className="mt-1 text-xs text-slate-600">{reason}</p>}
    </div>
  )
}

const emDash = (n: number | null, format: (v: number) => string): string => (n === null ? '—' : format(n))

export default function AgencyReportsPage() {
  useEffect(() => {
    document.title = 'Reports - TruckOpti'
  }, [])

  const today = useMemo(() => todayIso(), [])
  const [from, setFrom] = useState(() => initialPeriod().from)
  const [to, setTo] = useState(() => initialPeriod().to)
  // The period the user last asked for with Apply (or the mount default).
  const [requested, setRequested] = useState<Period>(initialPeriod)
  // The lists and the period they were loaded for, published together. A failed or superseded
  // request never touches this, so a table never shows one period's data under another period.
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [denied, setDenied] = useState(false)
  const [tab, setTab] = useState<Tab>('truckCost')
  const [periodError, setPeriodError] = useState<string | null>(null)
  // Only the newest request may publish a snapshot or clear the loading state.
  const requestSeq = useRef(0)

  const load = useCallback(async (period: Period) => {
    const seq = ++requestSeq.current
    try {
      setError(null)
      const [trucks, fuelLogs, tyres, tyreEvents, expenses, invoices, clients] = await Promise.all([
        agencyFleetCareApi.listTrucks(),
        agencyFleetCareApi.listFuelLogs(period),
        agencyFleetCareApi.listTyres(),
        agencyFleetCareApi.listTyreEvents(),
        agencyExpensesApi.listExpenses(period.from, period.to),
        agencyInvoicesApi.listInvoices(),
        agencyInvoicesApi.listClients(),
      ])
      if (seq !== requestSeq.current) return
      setSnapshot({ range: period, trucks, fuelLogs, tyres, tyreEvents, expenses, invoices, clients })
      setDenied(false)
    } catch (err) {
      if (seq !== requestSeq.current) return
      logger.error('[AgencyReportsPage] load failed:', err)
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
      setPeriodError('The start date must be on or before the end date.')
      return
    }
    setPeriodError(null)
    const next: Period = { from, to }
    setRequested(next)
    setLoading(true)
    load(next)
  }

  // The period the shown lists belong to. While a newer period is failing, this stays on the last
  // period that loaded, and every CSV stays disabled (see csvReady).
  const appliedRange: Period = snapshot?.range ?? requested
  const { trucks, fuelLogs, tyres, tyreEvents, expenses, invoices, clients } = snapshot ?? NO_LISTS
  const csvReady =
    snapshot !== null &&
    !loading &&
    error === null &&
    snapshot.range.from === requested.from &&
    snapshot.range.to === requested.to

  const rangeFuelLogs = useMemo(
    () => fuelLogs.filter((l) => l.filled_on >= appliedRange.from && l.filled_on <= appliedRange.to),
    [fuelLogs, appliedRange]
  )

  const costReport = useMemo(
    () => truckCostReport({ from: appliedRange.from, to: appliedRange.to, trucks, fuelLogs, tyres, tyreEvents, expenses }),
    [appliedRange, trucks, fuelLogs, tyres, tyreEvents, expenses]
  )
  const efficiencyReport = useMemo(() => fuelEfficiencyReport({ trucks, fuelLogs: rangeFuelLogs }), [trucks, rangeFuelLogs])
  const tyresReport = useMemo(() => tyreReport({ tyres, tyreEvents, trucks }), [tyres, tyreEvents, trucks])
  const summaryReport = useMemo(
    () => expenseSummaryReport({ from: appliedRange.from, to: appliedRange.to, trucks, expenses, fuelLogs }),
    [appliedRange, trucks, expenses, fuelLogs]
  )
  // Outstanding money is as of today (not the chosen period), so it is independent of the period.
  const outstanding = useMemo(() => outstandingReport({ asOf: today, invoices, clients }), [today, invoices, clients])

  const rangeFileStem = `${appliedRange.from}-to-${appliedRange.to}`

  const tabRefs = useRef<Record<Tab, HTMLButtonElement | null>>({ truckCost: null, fuel: null, tyres: null, expenseSummary: null, outstanding: null })
  const handleTabKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next = index
    if (event.key === 'ArrowRight') next = (index + 1) % TABS.length
    else if (event.key === 'ArrowLeft') next = (index + TABS.length - 1) % TABS.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = TABS.length - 1
    else return
    event.preventDefault()
    setTab(TABS[next].id)
    tabRefs.current[TABS[next].id]?.focus()
  }

  if (loading) {
    return (
      <div role="status" aria-busy="true" className="min-h-screen flex items-center justify-center" data-testid="reports-loading">
        <RefreshCw className="animate-spin text-indigo-600" size={32} aria-hidden="true" />
        <span className="sr-only">Loading reports…</span>
      </div>
    )
  }

  if (denied) {
    return (
      <div className="p-4 md:p-8 max-w-2xl mx-auto" data-testid="reports-denied">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-center">
          <ShieldAlert className="mx-auto text-amber-700" size={32} aria-hidden="true" />
          <h1 className="mt-3 text-lg font-bold text-slate-900">You do not have access to reports</h1>
          <p className="mt-1 text-sm text-slate-700">Ask the agency owner for staff access.</p>
        </div>
      </div>
    )
  }

  return (
    <div className="p-4 md:p-8 space-y-6 max-w-2xl md:max-w-5xl mx-auto">
      <div>
        <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">Reports</h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          What every truck costs, how far a litre goes, tyre value and spend by category over a chosen period.
        </p>
      </div>

      {error && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => {
              setLoading(true)
              load(requested)
            }}
            className={`min-h-[44px] rounded-xl border border-red-300 px-4 font-semibold ${FOCUS_RING}`}
          >
            Try again
          </button>
        </div>
      )}

      <section aria-labelledby="reports-period-heading" className={CARD}>
        <h2 id="reports-period-heading" className="text-base font-bold text-slate-900">Period</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 sm:items-end">
          <div>
            <label htmlFor="reports-from" className="block text-sm font-medium text-slate-800">From</label>
            <input id="reports-from" type="date" value={from} max={today} onChange={(e) => setFrom(e.target.value)} className={INPUT} />
          </div>
          <div>
            <label htmlFor="reports-to" className="block text-sm font-medium text-slate-800">To</label>
            <input id="reports-to" type="date" value={to} max={today} onChange={(e) => setTo(e.target.value)} className={INPUT} />
          </div>
          <button type="button" onClick={applyPeriod} className={SECONDARY_BUTTON}>
            Apply period
          </button>
        </div>
        <FormError message={periodError} />
      </section>

      <div role="tablist" aria-label="Reports sections" className="flex gap-1 overflow-x-auto rounded-2xl border border-slate-200 bg-slate-50 p-1">
        {TABS.map((t, i) => (
          <button
            key={t.id}
            ref={(el) => {
              tabRefs.current[t.id] = el
            }}
            type="button"
            role="tab"
            id={`tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`panel-${t.id}`}
            tabIndex={tab === t.id ? 0 : -1}
            onClick={() => setTab(t.id)}
            onKeyDown={(e) => handleTabKey(e, i)}
            className={`min-h-[44px] flex-1 whitespace-nowrap rounded-xl px-4 text-sm font-semibold ${FOCUS_RING} ${
              tab === t.id ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-700'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'truckCost' && (
        <div role="tabpanel" id="panel-truckCost" aria-labelledby="tab-truckCost" className="space-y-4">
          <section aria-labelledby="truck-cost-heading" className={CARD}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 id="truck-cost-heading" className="text-base font-bold text-slate-900">Truck cost</h2>
                <p className="text-sm text-slate-600">Fuel, other expenses and tyre purchases per truck, {appliedRange.from} to {appliedRange.to}.</p>
              </div>
              <DownloadCsvButton
                testId="reports-csv-truckCost"
                disabled={!csvReady || costReport.rows.length === 0}
                reason={csvReady ? 'No trucks to report yet.' : PERIOD_NOT_READY}
                onClick={() => downloadCsv(`truck-cost-${rangeFileStem}.csv`, truckCostReportCsv(costReport))}
              />
            </div>
            {costReport.rows.length === 0 ? (
              <Empty testId="reports-truck-cost-empty">Add a truck in Fleet to see its cost.</Empty>
            ) : (
              <div role="region" tabIndex={0} aria-label="Truck cost table" className={SCROLL_REGION}>
                <table className="min-w-full whitespace-nowrap text-left text-sm">
                  <caption className="sr-only">Cost per truck for {appliedRange.from} to {appliedRange.to}</caption>
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-600">
                      <th scope="col" className="py-2 pr-4 font-semibold">Truck</th>
                      <th scope="col" className="py-2 pr-4 text-right font-semibold">Litres</th>
                      <th scope="col" className="py-2 pr-4 text-right font-semibold">Fuel cost (logs + expense entries)</th>
                      <th scope="col" className="py-2 pr-4 text-right font-semibold">Other expenses</th>
                      <th scope="col" className="py-2 pr-4 text-right font-semibold">Tyre purchases (attributed to first truck fitted)</th>
                      <th scope="col" className="py-2 pr-4 text-right font-semibold">Total cost</th>
                      <th scope="col" className="py-2 pr-4 text-right font-semibold">Km run</th>
                      <th scope="col" className="py-2 text-right font-semibold">Cost per km</th>
                    </tr>
                  </thead>
                  <tbody>
                    {costReport.rows.map((r) => (
                      <tr key={r.truckId} className="border-b border-slate-100">
                        <td className="py-2 pr-4">{r.rcNumber}</td>
                        <td className="py-2 pr-4 text-right">{r.litres.toFixed(2)}</td>
                        <td className="py-2 pr-4 text-right">{formatRupees(r.fuelCost)}</td>
                        <td className="py-2 pr-4 text-right">{formatRupees(r.otherExpensesCost)}</td>
                        <td className="py-2 pr-4 text-right">{formatRupees(r.tyrePurchaseCost)}</td>
                        <td className="py-2 pr-4 text-right font-medium">{formatRupees(r.totalCost)}</td>
                        <td className="py-2 pr-4 text-right">{r.kmRun.toLocaleString('en-IN')}</td>
                        <td className="py-2 text-right">{emDash(r.costPerKm, formatRupees)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-slate-200 text-slate-700">
                      <th scope="row" className="py-2 pr-4 text-left font-semibold">TOTAL</th>
                      <td className="py-2 pr-4 text-right">{costReport.totals.litres.toFixed(2)}</td>
                      <td className="py-2 pr-4 text-right">{formatRupees(costReport.totals.fuelCost)}</td>
                      <td className="py-2 pr-4 text-right">{formatRupees(costReport.totals.otherExpensesCost)}</td>
                      <td className="py-2 pr-4 text-right">{formatRupees(costReport.totals.tyrePurchaseCost)}</td>
                      <td className="py-2 pr-4 text-right font-semibold">{formatRupees(costReport.totals.totalCost)}</td>
                      <td className="py-2 pr-4 text-right">{costReport.totals.kmRun.toLocaleString('en-IN')}</td>
                      <td className="py-2 text-right">{emDash(costReport.totals.costPerKm, formatRupees)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {tab === 'fuel' && (
        <div role="tabpanel" id="panel-fuel" aria-labelledby="tab-fuel" className="space-y-4">
          <section aria-labelledby="fuel-efficiency-heading" className={CARD}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 id="fuel-efficiency-heading" className="text-base font-bold text-slate-900">Fuel efficiency</h2>
                <p className="text-sm text-slate-600">Km per litre per truck over fills made {appliedRange.from} to {appliedRange.to}.</p>
              </div>
              <DownloadCsvButton
                testId="reports-csv-fuel"
                disabled={!csvReady || efficiencyReport.rows.length === 0}
                reason={csvReady ? 'No fuel was filled in this period.' : PERIOD_NOT_READY}
                onClick={() => downloadCsv(`fuel-efficiency-${rangeFileStem}.csv`, fuelEfficiencyReportCsv(efficiencyReport))}
              />
            </div>
            {efficiencyReport.rows.length === 0 ? (
              <Empty testId="reports-fuel-empty">No fuel was filled in this period.</Empty>
            ) : (
              <>
                <p className="text-sm text-slate-700" data-testid="reports-fleet-summary">
                  Fleet median {emDash(efficiencyReport.fleetMedianKmPerLitre, (v) => v.toFixed(2))} km/L · average{' '}
                  {emDash(efficiencyReport.fleetAveragePricePerLitre, formatRupees)} per litre ·{' '}
                  {efficiencyReport.fleetTotalLitres.toFixed(2)} L filled.
                </p>
                <div role="region" tabIndex={0} aria-labelledby="fuel-efficiency-heading" className={SCROLL_REGION}>
                  <table className="min-w-full whitespace-nowrap text-left text-sm">
                    <caption className="sr-only">Fuel efficiency per truck, worst first</caption>
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-600">
                        <th scope="col" className="py-2 pr-4 font-semibold">Truck</th>
                        <th scope="col" className="py-2 pr-4 text-right font-semibold">Fills</th>
                        <th scope="col" className="py-2 pr-4 text-right font-semibold">Km per litre</th>
                        <th scope="col" className="py-2 pr-4 text-right font-semibold">Average price per litre</th>
                        <th scope="col" className="py-2 pr-4 text-right font-semibold">Total litres</th>
                        <th scope="col" className="py-2 font-semibold">Low efficiency</th>
                      </tr>
                    </thead>
                    <tbody>
                      {efficiencyReport.rows.map((r) => (
                        <tr key={r.truckId} className="border-b border-slate-100">
                          <td className="py-2 pr-4">{r.label}</td>
                          <td className="py-2 pr-4 text-right">{r.fills}</td>
                          <td className="py-2 pr-4 text-right" data-testid={`km-per-litre-${r.truckId}`}>
                            {r.kmPerLitre === null ? 'Not enough data' : r.kmPerLitre.toFixed(2)}
                          </td>
                          <td className="py-2 pr-4 text-right">{emDash(r.averagePricePerLitre, formatRupees)}</td>
                          <td className="py-2 pr-4 text-right">{r.totalLitres.toFixed(2)}</td>
                          <td className={`py-2 ${r.lowEfficiency ? 'font-semibold text-amber-800' : 'text-slate-600'}`}>
                            {r.lowEfficiency ? 'yes' : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>
        </div>
      )}

      {tab === 'tyres' && (
        <div role="tabpanel" id="panel-tyres" aria-labelledby="tab-tyres" className="space-y-4">
          <section aria-labelledby="tyres-heading" className={CARD}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 id="tyres-heading" className="text-base font-bold text-slate-900">Tyres</h2>
                <p className="text-sm text-slate-600">Every tyre with its life km and cost per 1,000 km, regardless of the period.</p>
              </div>
              <DownloadCsvButton
                testId="reports-csv-tyres"
                disabled={!csvReady || tyresReport.rows.length === 0}
                reason={csvReady ? 'No tyres recorded yet.' : PERIOD_NOT_READY}
                onClick={() => downloadCsv('tyres.csv', tyreReportCsv(tyresReport))}
              />
            </div>
            {tyresReport.rows.length === 0 ? (
              <Empty testId="reports-tyres-empty">No tyres recorded yet. Add one on the Fleet page.</Empty>
            ) : (
              <div role="region" tabIndex={0} aria-labelledby="tyres-heading" className={SCROLL_REGION}>
                <table className="min-w-full whitespace-nowrap text-left text-sm">
                  <caption className="sr-only">Tyre report, one row per tyre</caption>
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-600">
                      <th scope="col" className="py-2 pr-4 font-semibold">Serial</th>
                      <th scope="col" className="py-2 pr-4 font-semibold">Brand</th>
                      <th scope="col" className="py-2 pr-4 font-semibold">Size</th>
                      <th scope="col" className="py-2 pr-4 font-semibold">Status</th>
                      <th scope="col" className="py-2 pr-4 text-right font-semibold">Purchase cost</th>
                      <th scope="col" className="py-2 pr-4 text-right font-semibold">Life km</th>
                      <th scope="col" className="py-2 pr-4 text-right font-semibold">Cost per 1,000 km</th>
                      <th scope="col" className="py-2 pr-4 font-semibold">Truck</th>
                      <th scope="col" className="py-2 font-semibold">Position</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tyresReport.rows.map((r) => (
                      <tr key={r.tyreId} className="border-b border-slate-100">
                        <td className="py-2 pr-4">{r.serialNo}</td>
                        <td className="py-2 pr-4">{r.brand}</td>
                        <td className="py-2 pr-4">{r.size}</td>
                        <td className="py-2 pr-4 text-slate-600">{r.status}</td>
                        <td className="py-2 pr-4 text-right">{formatRupees(r.purchaseCost)}</td>
                        <td className="py-2 pr-4 text-right">{r.lifeKm.toLocaleString('en-IN')}</td>
                        <td className="py-2 pr-4 text-right">{emDash(r.costPerThousandKm, formatRupees)}</td>
                        <td className="py-2 pr-4">{r.currentTruckRc ?? '—'}</td>
                        <td className="py-2">{r.currentPosition ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {tyresReport.brands.length > 0 && (
            <section aria-labelledby="tyre-brands-heading" className={CARD}>
              <h2 id="tyre-brands-heading" className="text-base font-bold text-slate-900">Brand summary</h2>
              <p className="text-sm text-slate-600">Brands ordered by average cost per 1,000 km; tyres that have not run yet are skipped.</p>
              <div role="region" tabIndex={0} aria-labelledby="tyre-brands-heading" className={SCROLL_REGION}>
                <table className="min-w-full whitespace-nowrap text-left text-sm">
                  <caption className="sr-only">Average life km and cost per 1,000 km by brand</caption>
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-600">
                      <th scope="col" className="py-2 pr-4 font-semibold">Brand</th>
                      <th scope="col" className="py-2 pr-4 text-right font-semibold">Tyres</th>
                      <th scope="col" className="py-2 pr-4 text-right font-semibold">Average life km</th>
                      <th scope="col" className="py-2 text-right font-semibold">Average cost per 1,000 km</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tyresReport.brands.map((b) => (
                      <tr key={b.brand} className="border-b border-slate-100">
                        <td className="py-2 pr-4">{b.brand}</td>
                        <td className="py-2 pr-4 text-right">{b.tyreCount}</td>
                        <td className="py-2 pr-4 text-right">{emDash(b.averageLifeKm, (v) => v.toLocaleString('en-IN'))}</td>
                        <td className="py-2 text-right">{emDash(b.averageCostPerThousandKm, formatRupees)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      )}

      {tab === 'expenseSummary' && (
        <div role="tabpanel" id="panel-expenseSummary" aria-labelledby="tab-expenseSummary" className="space-y-4">
          <section aria-labelledby="expense-summary-heading" className={CARD}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 id="expense-summary-heading" className="text-base font-bold text-slate-900">Expense summary</h2>
                <p className="text-sm text-slate-600">Spend by category and month for {appliedRange.from} to {appliedRange.to}.</p>
              </div>
              <DownloadCsvButton
                testId="reports-csv-expenseSummary"
                disabled={!csvReady || summaryReport.totalPaise === 0}
                reason={csvReady ? 'No expenses or fuel in this period.' : PERIOD_NOT_READY}
                onClick={() => downloadCsv(`expense-summary-${rangeFileStem}.csv`, expenseSummaryCsv(summaryReport))}
              />
            </div>
            {summaryReport.totalPaise === 0 ? (
              <Empty testId="reports-expense-summary-empty">No expenses or fuel recorded in this period.</Empty>
            ) : (
              <div role="region" tabIndex={0} aria-labelledby="expense-summary-heading" className={SCROLL_REGION}>
                <table className="min-w-full whitespace-nowrap text-left text-sm">
                  <caption className="sr-only">Expenses by category and month</caption>
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-600">
                      <th scope="col" className="py-2 pr-4 font-semibold">Category</th>
                      {summaryReport.months.map((m) => (
                        <th key={m} scope="col" className="py-2 pr-4 text-right font-semibold">{m}</th>
                      ))}
                      <th scope="col" className="py-2 text-right font-semibold">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summaryReport.rows.map((r) => (
                      <tr key={r.category} className="border-b border-slate-100">
                        <th scope="row" className="py-2 pr-4 text-left font-medium">{CATEGORY_LABEL[r.category] ?? r.category}</th>
                        {r.cells.map((paise, i) => (
                          <td key={summaryReport.months[i]} className="py-2 pr-4 text-right">{paise === 0 ? '—' : formatPaise(paise)}</td>
                        ))}
                        <td className="py-2 text-right font-medium">{r.totalPaise === 0 ? '—' : formatPaise(r.totalPaise)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-slate-200 text-slate-700">
                      <th scope="row" className="py-2 pr-4 text-left font-semibold">TOTAL</th>
                      {summaryReport.monthTotals.map((paise, i) => (
                        <td key={summaryReport.months[i]} className="py-2 pr-4 text-right">{paise === 0 ? '—' : formatPaise(paise)}</td>
                      ))}
                      <td className="py-2 text-right font-semibold">{formatPaise(summaryReport.totalPaise)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </section>

          {summaryReport.topTrucks.length > 0 && (
            <section aria-labelledby="top-trucks-heading" className={CARD}>
              <h2 id="top-trucks-heading" className="text-base font-bold text-slate-900">Trucks with the highest spend</h2>
              <div role="region" tabIndex={0} aria-labelledby="top-trucks-heading" className={SCROLL_REGION}>
                <table className="min-w-full whitespace-nowrap text-left text-sm">
                  <caption className="sr-only">Trucks with the highest spend in this period</caption>
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-600">
                      <th scope="col" className="py-2 pr-4 font-semibold">Truck</th>
                      <th scope="col" className="py-2 text-right font-semibold">Total expense</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summaryReport.topTrucks.map((t) => (
                      <tr key={t.truckId} className="border-b border-slate-100">
                        <td className="py-2 pr-4">{t.rcNumber}</td>
                        <td className="py-2 text-right font-medium">{formatPaise(t.totalPaise)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      )}

      {tab === 'outstanding' && (
        <div role="tabpanel" id="panel-outstanding" aria-labelledby="tab-outstanding" className="space-y-4">
          <section aria-labelledby="outstanding-heading" className={CARD}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 id="outstanding-heading" className="text-base font-bold text-slate-900">Outstanding and ageing</h2>
                <p className="text-sm text-slate-600">
                  Unpaid and part-paid invoices by client, as of {outstanding.asOf}. Days past the due date (invoice date plus the client&apos;s payment terms).
                </p>
              </div>
              <DownloadCsvButton
                testId="reports-csv-outstanding"
                disabled={!csvReady || outstanding.rows.length === 0}
                reason={csvReady ? 'No outstanding invoices.' : PERIOD_NOT_READY}
                onClick={() => downloadCsv(`outstanding-${outstanding.asOf}.csv`, outstandingReportCsv(outstanding))}
              />
            </div>
            {outstanding.rows.length === 0 ? (
              <Empty testId="reports-outstanding-empty">No outstanding invoices. Every issued invoice is paid or cancelled.</Empty>
            ) : (
              <>
                {(outstanding.clientsWithoutTerms > 0 || outstanding.skippedInvoices > 0) && (
                  <div className="space-y-1 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" data-testid="reports-outstanding-notes">
                    {outstanding.clientsWithoutTerms > 0 && (
                      <p>
                        {outstanding.clientsWithoutTerms} client{outstanding.clientsWithoutTerms === 1 ? ' has' : 's have'} no payment terms, so their invoices are aged from the invoice date.
                      </p>
                    )}
                    {outstanding.skippedInvoices > 0 && (
                      <p>{outstanding.skippedInvoices} open invoice{outstanding.skippedInvoices === 1 ? ' has' : 's have'} no readable date and {outstanding.skippedInvoices === 1 ? 'is' : 'are'} left out of these totals.</p>
                    )}
                  </div>
                )}
                <div role="region" tabIndex={0} aria-labelledby="outstanding-heading" className={SCROLL_REGION}>
                  <table className="min-w-full whitespace-nowrap text-left text-sm">
                    <caption className="sr-only">Outstanding money and ageing by client as of {outstanding.asOf}</caption>
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-600">
                        {OUTSTANDING_HEADERS.map((h, i) => (
                          <th key={h} scope="col" className={`py-2 pr-4 font-semibold ${i === 0 ? '' : 'text-right'}`}>
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {outstanding.rows.map((r) => (
                        <tr key={r.clientId || r.clientName} className="border-b border-slate-100">
                          <th scope="row" className="py-2 pr-4 text-left font-medium">
                            {r.clientName}
                          </th>
                          <td className="py-2 pr-4 text-right">{r.openInvoices}</td>
                          <td className="py-2 pr-4 text-right font-medium">{formatPaise(r.outstandingPaise)}</td>
                          {AGE_BUCKETS.map((b) => (
                            <td key={b} className={`py-2 pr-4 text-right ${b === 'days90plus' && r.buckets[b] > 0 ? 'font-semibold text-red-800' : ''}`}>
                              {r.buckets[b] === 0 ? '—' : formatPaise(r.buckets[b])}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="border-t border-slate-200 text-slate-700">
                        <th scope="row" className="py-2 pr-4 text-left font-semibold">TOTAL</th>
                        <td className="py-2 pr-4 text-right">{outstanding.totals.openInvoices}</td>
                        <td className="py-2 pr-4 text-right font-semibold">{formatPaise(outstanding.totals.outstandingPaise)}</td>
                        {AGE_BUCKETS.map((b) => (
                          <td key={b} className="py-2 pr-4 text-right">
                            {outstanding.totals.buckets[b] === 0 ? '—' : formatPaise(outstanding.totals.buckets[b])}
                          </td>
                        ))}
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </>
            )}
          </section>
        </div>
      )}
    </div>
  )
}
