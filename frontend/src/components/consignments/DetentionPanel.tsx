import { useEffect, useId, useState } from 'react'
import type { FormEvent } from 'react'
import { ChevronDown, ChevronUp, Timer } from 'lucide-react'
import { formatPaise } from '../../lib/rupees'
import { formatValidUntil, indiaLocalToIso, isoToIndiaLocal } from '../../lib/goodsInvoices'
import {
  checkStopTimes,
  describeTerms,
  formatDuration,
  stopCharge,
  type DetentionTerms,
  type StopKind,
  type StopTimes,
} from '../../lib/detention'
import { readDetention, setStopTimes, type DetentionRead } from '../../services/agencyDetentionApi'

/**
 * Detention of one LR (#136). The staff record when the truck reached and left the pickup and the drop; the panel
 * works out the waiting time beyond the client's free hours and what it comes to at the client's rate. Collapsed by
 * default and loaded only when opened. The amounts are a record for the agency's own bill; nothing is charged here.
 */

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900'
const INPUT = `mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 ${FOCUS_RING}`
const PRIMARY = `min-h-[44px] rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60 ${FOCUS_RING}`

const STOP_LABEL: Record<StopKind, string> = { pickup: 'Pickup', drop: 'Drop' }

export interface DetentionPanelProps {
  consignmentId: string
  grNumber: string
  /** dispatcher or fleet manager: record the arrival and release times. */
  canManage: boolean
  /** Called after a save so the page reloads the LR (and its version). */
  onSaved?: () => void | Promise<void>
}

interface StopSectionProps {
  consignmentId: string
  grNumber: string
  stop: StopKind
  times: StopTimes
  terms: DetentionTerms | null
  version: number
  canManage: boolean
  onSaved: () => Promise<void>
}

function StopSection({ consignmentId, grNumber, stop, times, terms, version, canManage, onSaved }: StopSectionProps) {
  const idPrefix = useId()
  const [arrived, setArrived] = useState('')
  const [released, setReleased] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    setArrived(times.arrivedAt ? isoToIndiaLocal(times.arrivedAt) ?? '' : '')
    setReleased(times.releasedAt ? isoToIndiaLocal(times.releasedAt) ?? '' : '')
  }, [times.arrivedAt, times.releasedAt])

  const charge = stopCharge(times, terms)
  const label = STOP_LABEL[stop]

  const handleSave = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (saving) return
    setSaved(false)
    const arrivedAt = arrived.trim() === '' ? null : indiaLocalToIso(arrived)
    const releasedAt = released.trim() === '' ? null : indiaLocalToIso(released)
    if ((arrived.trim() !== '' && !arrivedAt) || (released.trim() !== '' && !releasedAt)) {
      setError('Enter a full date and time.')
      return
    }
    const problem = checkStopTimes({ arrivedAt, releasedAt })
    if (problem) {
      setError(problem)
      return
    }
    setSaving(true)
    setError(null)
    try {
      const result = await setStopTimes({ consignmentId, stop, arrivedAt, releasedAt, expectedVersion: version })
      if (!result.ok) {
        setError(result.message)
        return
      }
      setSaved(true)
      await onSaved()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to save the stop times.')
    } finally {
      setSaving(false)
    }
  }

  const errorId = `${idPrefix}-error`
  return (
    <section className="space-y-2 rounded-lg border border-slate-200 p-3 dark:border-slate-700" data-testid={`detention-${stop}-${consignmentId}`}>
      <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{label}</h4>
      <p className="text-sm text-slate-800 dark:text-slate-200">
        Arrived: {times.arrivedAt ? formatValidUntil(times.arrivedAt) : 'not recorded'}
        <span className="mx-2 text-slate-400" aria-hidden="true">|</span>
        Left: {times.releasedAt ? formatValidUntil(times.releasedAt) : 'not recorded'}
      </p>
      {charge.waitedMinutes !== null && (
        <p className="text-sm text-slate-800 dark:text-slate-200" data-testid={`detention-${stop}-charge-${consignmentId}`}>
          Waited {formatDuration(charge.waitedMinutes)}.{' '}
          {!terms
            ? 'Set this client’s free hours and rate on Clients to work out a charge.'
            : charge.amountPaise > 0
              ? `Detention: ${formatDuration(charge.chargeableMinutes)} over the free time, ${charge.units} ${terms.unit}${charge.units === 1 ? '' : 's'} = ${formatPaise(charge.amountPaise)}.`
              : 'Within the free time, no detention.'}
        </p>
      )}
      {canManage && (
        <form onSubmit={handleSave} className="grid gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-end" aria-label={`${label} times of ${grNumber}`}>
          <div>
            <label htmlFor={`${idPrefix}-arrived`} className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Truck arrived (India time)
            </label>
            <input
              id={`${idPrefix}-arrived`}
              type="datetime-local"
              value={arrived}
              onChange={(e) => setArrived(e.target.value)}
              aria-describedby={error ? errorId : undefined}
              data-testid={`detention-${stop}-arrived-${consignmentId}`}
              className={INPUT}
            />
          </div>
          <div>
            <label htmlFor={`${idPrefix}-released`} className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Truck left (India time)
            </label>
            <input
              id={`${idPrefix}-released`}
              type="datetime-local"
              value={released}
              onChange={(e) => setReleased(e.target.value)}
              aria-describedby={error ? errorId : undefined}
              data-testid={`detention-${stop}-released-${consignmentId}`}
              className={INPUT}
            />
          </div>
          <button type="submit" disabled={saving} className={PRIMARY} data-testid={`detention-${stop}-save-${consignmentId}`}>
            {saving ? 'Saving…' : `Save ${label.toLowerCase()} times`}
          </button>
          {error && (
            <p id={errorId} role="alert" className="text-xs text-red-800 sm:col-span-3 dark:text-red-300">{error}</p>
          )}
          {saved && !error && (
            <p role="status" className="text-xs text-green-800 sm:col-span-3 dark:text-green-300">{label} times saved.</p>
          )}
        </form>
      )}
    </section>
  )
}

export default function DetentionPanel({ consignmentId, grNumber, canManage, onSaved }: DetentionPanelProps) {
  const [open, setOpen] = useState(false)
  const [data, setData] = useState<DetentionRead | null>(null)
  const [error, setError] = useState<string | null>(null)
  const idPrefix = useId()

  async function load(): Promise<void> {
    setError(null)
    try {
      setData(await readDetention(consignmentId))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load the stop times.')
    }
  }

  useEffect(() => {
    if (!open) return
    let cancelled = false
    readDetention(consignmentId)
      .then((read) => {
        if (!cancelled) setData(read)
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Failed to load the stop times.')
      })
    return () => {
      cancelled = true
    }
  }, [open, consignmentId])

  const afterSave = async () => {
    await load()
    await onSaved?.()
  }

  const total = data
    ? stopCharge(data.pickup, data.terms).amountPaise + stopCharge(data.drop, data.terms).amountPaise
    : 0

  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-900" data-testid={`detention-panel-${consignmentId}`}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={`${idPrefix}-body`}
        data-testid={`detention-toggle-${consignmentId}`}
        className={`flex min-h-[44px] w-full items-center justify-between gap-2 rounded-lg text-left text-sm font-semibold text-slate-900 dark:text-slate-100 ${FOCUS_RING}`}
      >
        <span className="flex items-center gap-2">
          <Timer size={16} aria-hidden="true" />
          Waiting time and detention
        </span>
        {open ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
      </button>

      {open && (
        <div id={`${idPrefix}-body`} className="space-y-3">
          {error && (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-red-800 dark:text-red-300">
              {error}
              <button type="button" onClick={() => void load()} className={`min-h-[44px] rounded-lg px-3 text-sm font-semibold underline ${FOCUS_RING}`}>
                Retry
              </button>
            </div>
          )}
          {!data && !error && <p className="text-sm text-slate-600 dark:text-slate-400">Loading…</p>}
          {data && (
            <>
              <p className="text-sm text-slate-800 dark:text-slate-200" data-testid={`detention-terms-${consignmentId}`}>
                {data.terms
                  ? `${data.clientName ?? 'Client'} terms: ${describeTerms(data.terms)}.`
                  : `${data.clientName ?? 'This client'} has no detention terms yet. Set free hours and a rate on Clients.`}
              </p>
              {(['pickup', 'drop'] as const).map((stop) => (
                <StopSection
                  key={stop}
                  consignmentId={consignmentId}
                  grNumber={grNumber}
                  stop={stop}
                  times={data[stop]}
                  terms={data.terms}
                  version={data.version}
                  canManage={canManage}
                  onSaved={afterSave}
                />
              ))}
              {total > 0 && (
                <p className="text-sm font-semibold text-slate-900 dark:text-slate-100" data-testid={`detention-total-${consignmentId}`}>
                  Detention on this LR: {formatPaise(total)}. Add it to the client&apos;s bill.
                </p>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}
