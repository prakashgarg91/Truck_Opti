import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { RefreshCw, ShieldAlert, Truck } from 'lucide-react'
import { useAuthStore } from '../stores/authStore'
import { logger } from '../utils/logger'
import { toUserFacingErrorMessage } from '../utils/userFacingError'
import { agencyJobsApi, type AgencyDriverAssignmentRow, type AgencyJob } from '../services/agencyPortalApi'
import { classifyTrucks, summarise, type FleetAvailabilityState } from '../lib/fleetAvailability'
import { busyTruckIds } from '../lib/truckSelection/busyTrucks'
import { vehicleTypeLabel } from '../lib/vehicleLabels'
import { useTruckCatalog } from '../lib/truckCatalog'
import { useServiceDueByTruck } from '../hooks/useServiceDue'
import { describeServiceDue } from '../lib/serviceSchedule'

// Truck availability board: every truck the assignable-trucks read returns
// (trucks with an assigned driver), classified point-in-time by the pure
// fleetAvailability lib against the busy-truck set computed from the agency
// jobs board. Read-only: dispatch itself stays on the Jobs page. The board
// refreshes itself every 60 s while the tab is visible, and always offers a
// manual Refresh with a Last updated stamp.

const REFRESH_MS = 60_000

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900'
const CARD = 'rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-800'

const DENIAL_MESSAGES = new Set(['Agency approval is required.', 'Your access scope does not allow this action.', 'Sign-in is required.'])
// Shown for any read failure that is not a real refusal, so a network or server error never reads as a role problem.
const LOAD_FAILED = 'Could not load truck availability. Check your connection and try again.'

type AvailabilityFilter = 'all' | FleetAvailabilityState

const FILTERS: readonly AvailabilityFilter[] = [
  'all',
  'available',
  'reserved',
  'on_job',
  'maintenance',
  'blocked_documents',
  'unavailable',
]

const STATE_LABEL: Record<FleetAvailabilityState, string> = {
  available: 'Available',
  reserved: 'Reserved',
  on_job: 'On job',
  maintenance: 'Maintenance',
  blocked_documents: 'Blocked',
  unavailable: 'Unavailable',
}

const STATE_BADGE: Record<FleetAvailabilityState, string> = {
  available: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400',
  reserved: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400',
  on_job: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400',
  maintenance: 'bg-violet-100 text-violet-700 dark:bg-violet-900/30 dark:text-violet-400',
  blocked_documents: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',
  unavailable: 'bg-slate-100 text-slate-700 dark:bg-slate-900/30 dark:text-slate-400',
}

// Same document names the fleetAvailability lib uses in its reasons.
const DOC_LABELS: Record<string, string> = {
  insurance: 'Insurance',
  fitness: 'Fitness certificate',
  puc: 'PUC',
  permit: 'Permit',
}

function formatClock(at: Date): string {
  return at.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })
}

/** End of the reservation holding the truck, as day + time; '—' when nothing holds it. */
function formatInstant(iso: string | null): string {
  if (iso === null) return '—'
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return '—'
  return new Date(ms).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
}

export default function AgencyAvailabilityPage() {
  // Loads the cloud truck catalog once and re-renders when it arrives, so labels and payloads use it.
  useTruckCatalog()
  // #137: service due soon / overdue next to the expiring documents (empty if the fleet read fails).
  const serviceDueByTruck = useServiceDueByTruck()
  useEffect(() => {
    document.title = 'Truck availability - TruckOpti'
  }, [])

  const { user } = useAuthStore()
  const [trucks, setTrucks] = useState<AgencyDriverAssignmentRow[]>([])
  const [jobs, setJobs] = useState<AgencyJob[]>([])
  const [classifiedAt, setClassifiedAt] = useState<Date | null>(null)
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [denied, setDenied] = useState(false)
  const [filter, setFilter] = useState<AvailabilityFilter>('all')

  // Only the newest load may write state, so a slow answer can never overwrite
  // a fresher one (manual Refresh racing the 60 s tick).
  const loadSeq = useRef(0)

  const load = useCallback(async () => {
    if (!user?.id) return
    const seq = ++loadSeq.current
    setRefreshing(true)
    try {
      setError(null)
      // Jobs load exactly like the AgencyJobsPage board does; without them an
      // on-job truck would read as available, so a failed read fails the board.
      const [truckRows, jobRows] = await Promise.all([
        agencyJobsApi.getAssignableDrivers(),
        agencyJobsApi.list(),
      ])
      if (seq !== loadSeq.current) return
      setTrucks(truckRows)
      setJobs(jobRows)
      const at = new Date()
      setClassifiedAt(at)
      setLastUpdated(at)
      setDenied(false)
    } catch (err) {
      if (seq !== loadSeq.current) return
      logger.error('[AgencyAvailabilityPage] load failed:', err)
      const message = toUserFacingErrorMessage(err, LOAD_FAILED)
      if (DENIAL_MESSAGES.has(message)) setDenied(true)
      else setError(LOAD_FAILED)
    } finally {
      if (seq === loadSeq.current) {
        setLoading(false)
        setRefreshing(false)
      }
    }
  }, [user?.id])

  useEffect(() => {
    load()
  }, [load])

  // Auto-refresh every 60 s. Paused while the tab is hidden so a background
  // board never burns reads; always cleared on unmount.
  useEffect(() => {
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return
      load()
    }, REFRESH_MS)
    return () => window.clearInterval(intervalId)
  }, [load])

  const busy = useMemo(() => busyTruckIds(jobs, trucks), [jobs, trucks])
  const rows = useMemo(
    () => (classifiedAt !== null ? classifyTrucks(trucks, classifiedAt, busy) : []),
    [trucks, classifiedAt, busy]
  )
  const summary = useMemo(() => summarise(rows), [rows])
  const filtered = filter === 'all' ? rows : rows.filter((r) => r.state === filter)

  const tiles = [
    { key: 'available-now', label: 'Available now', value: String(summary.counts.available) },
    {
      key: 'capacity-available',
      label: 'Capacity available',
      value: `${summary.availableCapacityKg.toLocaleString('en-IN')} kg`,
    },
    { key: 'reserved', label: 'Reserved', value: String(summary.counts.reserved) },
    { key: 'on-job', label: 'On job', value: String(summary.counts.on_job) },
    { key: 'blocked', label: 'Blocked', value: String(summary.counts.blocked_documents) },
  ]

  if (loading) {
    return (
      <div role="status" aria-busy="true" className="min-h-screen flex items-center justify-center" data-testid="availability-loading">
        <RefreshCw className="animate-spin text-indigo-600" size={32} aria-hidden="true" />
        <span className="sr-only">Loading truck availability…</span>
      </div>
    )
  }

  if (denied) {
    return (
      <div className="p-4 md:p-8 max-w-2xl mx-auto" data-testid="availability-denied">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-center">
          <ShieldAlert className="mx-auto text-amber-700" size={32} aria-hidden="true" />
          <h1 className="mt-3 text-lg font-bold text-slate-900">You do not have access to truck availability</h1>
          <p className="mt-1 text-sm text-slate-700">Ask the agency owner for staff access.</p>
        </div>
      </div>
    )
  }

  return (
    <div className="p-4 md:p-8 space-y-6 max-w-2xl md:max-w-5xl mx-auto">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold text-slate-800 dark:text-slate-100">
            <Truck size={22} aria-hidden="true" /> Truck availability
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Every truck with an assigned driver, and what is holding it. Refreshes every 60 seconds while this tab is visible.
          </p>
        </div>
        <div className="flex items-center gap-3">
          {lastUpdated !== null && (
            <p data-testid="availability-last-updated" className="text-xs text-slate-500 dark:text-slate-400">
              Last updated {formatClock(lastUpdated)}
            </p>
          )}
          <button
            type="button"
            onClick={() => { load() }}
            disabled={refreshing}
            aria-busy={refreshing}
            className={`inline-flex items-center gap-1.5 min-h-[44px] rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white disabled:opacity-60 ${FOCUS_RING}`}
          >
            <RefreshCw size={14} className={refreshing ? 'animate-spin' : undefined} aria-hidden="true" />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <span>{error}</span>
          <button type="button" onClick={() => { setLoading(true); load() }} className={`min-h-[44px] rounded-xl border border-red-300 px-4 font-semibold ${FOCUS_RING}`}>
            Try again
          </button>
        </div>
      )}

      {rows.length === 0 ? (
        <div className="text-center py-16" data-testid="availability-empty">
          <Truck size={48} className="text-slate-300 mx-auto mb-4" aria-hidden="true" />
          <p className="text-slate-500 dark:text-slate-400 text-sm font-medium">No trucks with an assigned driver yet</p>
          <p className="text-slate-600 dark:text-slate-400 text-xs mt-1">Assign a driver to a truck in Drivers to follow its availability here.</p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            {tiles.map((tile) => (
              <div key={tile.key} data-testid={`availability-tile-${tile.key}`} className={CARD}>
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">{tile.label}</p>
                <p className="mt-1 text-xl font-bold text-slate-900 dark:text-slate-100">{tile.value}</p>
              </div>
            ))}
          </div>

          <div role="group" aria-label="Filter trucks by state" className="flex gap-2 overflow-x-auto pb-1">
            {FILTERS.map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setFilter(f)}
                aria-pressed={filter === f}
                className={`flex-shrink-0 min-h-[44px] px-3 py-1.5 rounded-full text-xs font-semibold transition-colors ${FOCUS_RING} ${filter === f
                  ? 'bg-indigo-600 text-white'
                  : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-700'
                  }`}
              >
                {f === 'all' ? 'All' : STATE_LABEL[f]}
                <span className="ml-1">({f === 'all' ? rows.length : summary.counts[f]})</span>
              </button>
            ))}
          </div>

          <section aria-labelledby="availability-table-heading" className={CARD}>
            <h2 id="availability-table-heading" className="text-base font-bold text-slate-900 dark:text-slate-100">By truck</h2>
            <div role="region" tabIndex={0} aria-label="By truck table" className="relative w-full max-w-full overflow-x-auto">
              <table className="min-w-full whitespace-nowrap text-left text-sm">
                <caption className="sr-only">Every truck with an assigned driver, its state, capacity, next free time, expiring documents and service due</caption>
                <thead>
                  <tr className="border-b border-slate-200 text-slate-600">
                    <th scope="col" className="py-2 pr-4 font-semibold">Truck</th>
                    <th scope="col" className="py-2 pr-4 font-semibold">Driver</th>
                    <th scope="col" className="py-2 pr-4 font-semibold">State</th>
                    <th scope="col" className="py-2 pr-4 font-semibold">Capacity</th>
                    <th scope="col" className="py-2 pr-4 font-semibold">Next free</th>
                    <th scope="col" className="py-2 pr-4 font-semibold">Expiring documents</th>
                    <th scope="col" className="py-2 font-semibold">Service</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((row) => {
                    const truck = trucks.find((t) => t.id === row.truckId)
                    return (
                      <tr key={row.truckId} data-testid={`availability-row-${row.truckId}`} className="border-b border-slate-100">
                        <td className="py-2 pr-4">
                          <p className="font-medium text-slate-800 dark:text-slate-100">{truck?.rc_number ?? row.truckId}</p>
                          <p className="text-xs text-slate-500">{vehicleTypeLabel(truck?.vehicle_type)}</p>
                        </td>
                        <td className="py-2 pr-4">{truck?.drivers?.full_name ?? 'Unknown driver'}</td>
                        <td className="py-2 pr-4">
                          <span className={`text-xs px-2.5 py-1 rounded-full font-medium ${STATE_BADGE[row.state]}`}>{STATE_LABEL[row.state]}</span>
                          <span className="block mt-1 text-xs text-slate-500">{row.reason}</span>
                        </td>
                        <td className="py-2 pr-4">
                          {row.capacityKg !== null ? `${row.capacityKg.toLocaleString('en-IN')} kg` : 'Not recorded'}
                        </td>
                        <td className="py-2 pr-4">{formatInstant(row.nextFreeAt)}</td>
                        <td className="py-2 pr-4">
                          {row.docsExpiringSoon.length > 0
                            ? row.docsExpiringSoon.map((doc) => `${DOC_LABELS[doc.kind] ?? doc.kind} ${doc.expiry}`).join(', ')
                            : '—'}
                        </td>
                        <td className="py-2" data-testid={`availability-service-${row.truckId}`}>
                          {(() => {
                            const due = serviceDueByTruck.get(row.truckId)
                            if (!due || due.level === 'ok') return '—'
                            return (
                              <span className={due.level === 'overdue' ? 'font-semibold text-red-700 dark:text-red-400' : 'font-medium text-amber-700 dark:text-amber-400'}>
                                {describeServiceDue(due)}
                              </span>
                            )
                          })()}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  )
}
