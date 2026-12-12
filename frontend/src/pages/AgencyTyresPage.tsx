import { useCallback, useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { AlertCircle, CircleDot, RefreshCw, ShieldAlert } from 'lucide-react'
import toast from 'react-hot-toast'
import { logger } from '../utils/logger'
import { toUserFacingErrorMessage } from '../utils/userFacingError'
import {
  agencyFleetCareApi,
  type Refusal,
  type TruckRow,
  type TyreEventRow,
  type TyreRow,
} from '../services/agencyFleetCareApi'
import { subscriptionInfoFromError } from '../lib/subscriptionGuard'
import type { SubscriptionErrorInfo } from '../lib/billingState'
import { SubscriptionLimitPrompt } from '../components/billing/BillingGate'
import TyrePositionPicker from '../components/TyrePositionPicker'
import { describePosition } from '../lib/tyrePositions'
import {
  TYRE_EVENT_LABEL,
  formatRupees,
  parseTyreAddForm,
  parseTyreEventForm,
  tyreLifeKm,
  type FieldErrors,
  type TyreAddInput,
  type TyreEventInput,
  type TyreEventKind,
} from '../lib/fleetCare'

// TO-150 tyres. Every tyre, where it is fitted, its life in km and its history. Fleet managers and
// finance add tyres, fit, rotate, remove, puncture and retread them, and retire them from stock.
// Every other staff scope reads. The database enforces the rules (one truck at a time, unique
// position, no fitting a retired tyre); the checks here only give faster, plainer feedback.

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900'
const INPUT = `mt-1 w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm text-slate-900 disabled:opacity-60 ${FOCUS_RING}`
const PRIMARY_BUTTON = `min-h-[44px] rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white disabled:opacity-60 ${FOCUS_RING}`
const SECONDARY_BUTTON = `min-h-[44px] rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-800 disabled:opacity-60 ${FOCUS_RING}`
const DANGER_BUTTON = `min-h-[44px] rounded-xl border border-red-300 px-4 text-sm font-semibold text-red-800 disabled:opacity-60 ${FOCUS_RING}`
const CARD = 'rounded-2xl border border-slate-200 bg-white p-4 space-y-3'

const DENIAL_MESSAGES = new Set(['Agency approval is required.', 'Your access scope does not allow this action.', 'Sign-in is required.'])
// Shown for any read failure that is not a real refusal, so a network or server error never reads as a role problem.
const LOAD_FAILED = 'Could not load tyres. Check your connection and try again.'

const STATUS_STYLE: Record<TyreRow['status'], { label: string; tone: string }> = {
  stock: { label: 'In stock', tone: 'bg-slate-100 text-slate-800 border-slate-300' },
  fitted: { label: 'Fitted', tone: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  retired: { label: 'Retired', tone: 'bg-red-50 text-red-800 border-red-300' },
}

/** Events a tyre can take next, given its status. The database still re-checks each one. */
const NEXT_EVENTS: Record<TyreRow['status'], TyreEventKind[]> = {
  stock: ['fit', 'retread'],
  fitted: ['rotate', 'remove', 'puncture'],
  retired: [],
}

const EMPTY_ADD: TyreAddInput = { serialNo: '', brand: '', size: '', purchaseDate: '', cost: '' }
const EMPTY_EVENT: TyreEventInput = { event: '', truckId: '', position: '', odometerKm: '', eventOn: '', notes: '' }

function todayIso(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
}

function newKey(): string {
  return globalThis.crypto.randomUUID()
}

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null
  return (
    <p id={id} className="mt-1 flex items-center gap-1 text-xs text-red-700">
      <AlertCircle size={12} aria-hidden="true" />
      {message}
    </p>
  )
}

export default function AgencyTyresPage() {
  useEffect(() => {
    document.title = 'Tyres - TruckOpti'
  }, [])

  const today = useMemo(() => todayIso(), [])
  const [trucks, setTrucks] = useState<TruckRow[]>([])
  const [tyres, setTyres] = useState<TyreRow[]>([])
  const [events, setEvents] = useState<TyreEventRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [denied, setDenied] = useState(false)
  const [limitInfo, setLimitInfo] = useState<SubscriptionErrorInfo | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const [addForm, setAddForm] = useState<TyreAddInput>(EMPTY_ADD)
  const [addErrors, setAddErrors] = useState<FieldErrors<keyof TyreAddInput>>({})
  const [addKey, setAddKey] = useState(newKey)
  const [addRefusal, setAddRefusal] = useState<string | null>(null)

  const [eventTyre, setEventTyre] = useState('')
  const [eventForm, setEventForm] = useState<TyreEventInput>(EMPTY_EVENT)
  const [eventErrors, setEventErrors] = useState<FieldErrors<keyof TyreEventInput>>({})
  const [eventKey, setEventKey] = useState(newKey)
  const [eventRefusal, setEventRefusal] = useState<string | null>(null)

  const [confirmRetire, setConfirmRetire] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setError(null)
      const [t, ty, ev] = await Promise.all([
        agencyFleetCareApi.listTrucks(),
        agencyFleetCareApi.listTyres(),
        agencyFleetCareApi.listTyreEvents(),
      ])
      setTrucks(t)
      setTyres(ty)
      setEvents(ev)
      setDenied(false)
    } catch (err) {
      logger.error('[AgencyTyresPage] load failed:', err)
      const message = toUserFacingErrorMessage(err, LOAD_FAILED)
      if (DENIAL_MESSAGES.has(message)) setDenied(true)
      else setError(LOAD_FAILED)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const lifeById = useMemo(() => {
    const map = new Map<string, { lifeKm: number; retreads: number }>()
    for (const l of tyreLifeKm(events.map((e) => ({ tyreId: e.tyre_id, event: e.event, truckId: e.truck_id, odometerKm: e.odometer_km, eventOn: e.event_on })))) {
      map.set(l.tyreId, { lifeKm: l.lifeKm, retreads: l.retreads })
    }
    return map
  }, [events])

  const truckLabel = useCallback(
    (id: string | null) => {
      if (!id) return 'Not on a truck'
      const t = trucks.find((x) => x.id === id)
      return t ? t.rc_number : 'Unknown truck'
    },
    [trucks]
  )

  const selectedTyre = tyres.find((t) => t.id === eventTyre) ?? null
  const eventOptions = selectedTyre ? NEXT_EVENTS[selectedTyre.status] : []
  const needsPosition = eventForm.event === 'fit' || eventForm.event === 'rotate'

  // Positions on the chosen truck already holding another fitted tyre, so the picker can grey them out.
  const occupiedPositions = useMemo(() => {
    const map: Record<string, string> = {}
    if (!eventForm.truckId) return map
    for (const t of tyres) {
      if (t.status === 'fitted' && t.truck_id === eventForm.truckId && t.position && t.id !== eventTyre) map[t.position] = t.serial_no
    }
    return map
  }, [tyres, eventForm.truckId, eventTyre])

  const onAdd = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setLimitInfo(null)
    const parsed = parseTyreAddForm(addForm, today)
    if (!parsed.ok) {
      setAddErrors(parsed.errors)
      const first = (Object.keys(parsed.errors) as (keyof TyreAddInput)[])[0]
      document.getElementById(`tyre-${first}`)?.focus()
      return
    }
    setAddErrors({})
    setSubmitting(true)
    try {
      const result = await agencyFleetCareApi.addTyre({ ...parsed.value, idempotencyKey: addKey })
      if (result.ok) {
        toast.success(result.replay ? 'That tyre was already saved.' : 'Tyre added to stock.')
        setAddForm(EMPTY_ADD)
        setAddKey(newKey())
        setAddRefusal(null)
        await load()
      } else {
        setAddRefusal((result as Refusal).message)
      }
    } catch (err) {
      logger.error('[AgencyTyresPage] add failed:', err)
      const limit = subscriptionInfoFromError(err)
      if (limit) setLimitInfo(limit)
      else setAddRefusal(toUserFacingErrorMessage(err, 'Failed to save tyre'))
    } finally {
      setSubmitting(false)
    }
  }

  const onEvent = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setLimitInfo(null)
    if (!selectedTyre) {
      setEventErrors({ event: 'Choose a tyre first.' })
      return
    }
    const parsed = parseTyreEventForm(eventForm, today)
    if (!parsed.ok) {
      setEventErrors(parsed.errors)
      const first = (Object.keys(parsed.errors) as (keyof TyreEventInput)[])[0]
      document.getElementById(`tyre-event-${first}`)?.focus()
      return
    }
    setEventErrors({})
    setSubmitting(true)
    try {
      const result = await agencyFleetCareApi.recordTyreEvent({ tyreId: selectedTyre.id, ...parsed.value, idempotencyKey: eventKey })
      if (result.ok) {
        toast.success(result.replay ? 'That tyre event was already saved.' : `${TYRE_EVENT_LABEL[parsed.value.event]} recorded.`)
        setEventForm(EMPTY_EVENT)
        setEventTyre('')
        setEventKey(newKey())
        setEventRefusal(null)
        await load()
      } else {
        setEventRefusal((result as Refusal).message)
      }
    } catch (err) {
      logger.error('[AgencyTyresPage] event failed:', err)
      const limit = subscriptionInfoFromError(err)
      if (limit) setLimitInfo(limit)
      else setEventRefusal(toUserFacingErrorMessage(err, 'Failed to save tyre event'))
    } finally {
      setSubmitting(false)
    }
  }

  const retire = async (tyre: TyreRow) => {
    setLimitInfo(null)
    setSubmitting(true)
    try {
      const result = await agencyFleetCareApi.retireTyre({ tyreId: tyre.id, expectedVersion: tyre.version })
      if (result.ok) {
        toast.success('Tyre retired.')
        await load()
      } else {
        toast.error((result as Refusal).message)
      }
    } catch (err) {
      logger.error('[AgencyTyresPage] retire failed:', err)
      const limit = subscriptionInfoFromError(err)
      if (limit) setLimitInfo(limit)
      else toast.error(toUserFacingErrorMessage(err, 'Failed to retire tyre'))
    } finally {
      setConfirmRetire(null)
      setSubmitting(false)
    }
  }

  /** Retire / confirm buttons for a tyre in stock; shared by the phone cards and the table. */
  const retireActions = (t: TyreRow) =>
    t.status !== 'stock' ? null : confirmRetire === t.id ? (
      <span className="flex flex-wrap gap-2">
        <button type="button" disabled={submitting} onClick={() => retire(t)} className={DANGER_BUTTON}>
          Confirm retire
        </button>
        <button type="button" onClick={() => setConfirmRetire(null)} className={SECONDARY_BUTTON}>
          Keep tyre
        </button>
      </span>
    ) : (
      <button type="button" onClick={() => setConfirmRetire(t.id)} className={SECONDARY_BUTTON} aria-label={`Retire tyre ${t.serial_no}`}>
        Retire
      </button>
    )

  if (loading) {
    return (
      <div role="status" aria-busy="true" className="min-h-screen flex items-center justify-center" data-testid="tyres-loading">
        <RefreshCw className="animate-spin text-indigo-600" size={32} aria-hidden="true" />
        <span className="sr-only">Loading tyres…</span>
      </div>
    )
  }

  if (denied) {
    return (
      <div className="p-4 md:p-8 max-w-2xl mx-auto" data-testid="tyres-denied">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-center">
          <ShieldAlert className="mx-auto text-amber-700" size={32} aria-hidden="true" />
          <h1 className="mt-3 text-lg font-bold text-slate-900">You do not have access to tyres</h1>
          <p className="mt-1 text-sm text-slate-700">Ask the agency owner for staff access.</p>
        </div>
      </div>
    )
  }

  return (
    <div className="p-4 md:p-8 space-y-6 max-w-2xl md:max-w-5xl mx-auto">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-bold text-slate-900 dark:text-slate-100">
          <CircleDot size={22} aria-hidden="true" /> Tyres
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          Track every tyre, where it is fitted and how many km it has run. A tyre can sit on one truck at a time.
        </p>
      </div>

      {limitInfo && <SubscriptionLimitPrompt info={limitInfo} onDismiss={() => setLimitInfo(null)} />}

      {error && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <span>{error}</span>
          <button type="button" onClick={() => { setLoading(true); load() }} className={`min-h-[44px] rounded-xl border border-red-300 px-4 font-semibold ${FOCUS_RING}`}>
            Try again
          </button>
        </div>
      )}

      <section aria-labelledby="tyre-list-heading" className={CARD}>
        <h2 id="tyre-list-heading" className="text-base font-bold text-slate-900">All tyres</h2>
        {tyres.length === 0 ? (
          <p data-testid="tyres-empty" className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
            No tyres recorded yet. Add the first tyre below.
          </p>
        ) : (
          <>
            {/* #133: phones get one card per tyre; the table shows from md up. */}
            <ul aria-label="All tyres" data-testid="tyre-cards" className="space-y-2 md:hidden">
              {tyres.map((t) => {
                const life = lifeById.get(t.id)
                const style = STATUS_STYLE[t.status]
                return (
                  <li key={t.id} className="rounded-xl border border-slate-200 p-3 text-sm">
                    <div className="flex items-start justify-between gap-3">
                      <p className="min-w-0 truncate font-mono font-semibold text-slate-900">{t.serial_no}</p>
                      <span className={`inline-flex shrink-0 rounded-full border px-2 py-0.5 text-xs font-semibold ${style.tone}`}>{style.label}</span>
                    </div>
                    <p className="mt-1 text-slate-700">{t.brand} · {t.size}</p>
                    <p className="mt-0.5 text-slate-600">
                      {t.status === 'fitted' ? `${truckLabel(t.truck_id)} · ${describePosition(t.position ?? '')}` : truckLabel(t.truck_id)}
                    </p>
                    <p className="mt-0.5 text-slate-600">
                      {(life?.lifeKm ?? 0).toLocaleString('en-IN')} km · {formatRupees(t.cost)}
                    </p>
                    {t.status === 'stock' && <div className="mt-2">{retireActions(t)}</div>}
                  </li>
                )
              })}
            </ul>
            <div className="hidden md:block">
              <div role="region" tabIndex={0} aria-label="All tyres table" className="relative w-full max-w-full overflow-x-auto">
                <table className="min-w-full text-left text-sm">
                  <caption className="sr-only">Tyres with status, truck, position and life in km</caption>
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-600">
                      <th scope="col" className="py-2 pr-4 font-semibold">Serial</th>
                      <th scope="col" className="py-2 pr-4 font-semibold">Brand and size</th>
                      <th scope="col" className="py-2 pr-4 font-semibold">Status</th>
                      <th scope="col" className="py-2 pr-4 font-semibold">Truck and position</th>
                      <th scope="col" className="py-2 pr-4 text-right font-semibold">Life (km)</th>
                      <th scope="col" className="py-2 pr-4 text-right font-semibold">Cost</th>
                      <th scope="col" className="py-2 font-semibold"><span className="sr-only">Actions</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {tyres.map((t) => {
                      const life = lifeById.get(t.id)
                      const style = STATUS_STYLE[t.status]
                      return (
                        <tr key={t.id} className="border-b border-slate-100 align-top">
                          <td className="py-2 pr-4 font-mono">{t.serial_no}</td>
                          <td className="py-2 pr-4">{t.brand} · {t.size}</td>
                          <td className="py-2 pr-4">
                            <span className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-semibold ${style.tone}`}>{style.label}</span>
                          </td>
                          <td className="py-2 pr-4">
                            {t.status === 'fitted' ? `${truckLabel(t.truck_id)} · ${describePosition(t.position ?? '')}` : truckLabel(t.truck_id)}
                          </td>
                          <td className="py-2 pr-4 text-right" data-testid={`tyre-life-${t.id}`}>{(life?.lifeKm ?? 0).toLocaleString('en-IN')}</td>
                          <td className="py-2 pr-4 text-right">{formatRupees(t.cost)}</td>
                          <td className="py-2">{retireActions(t)}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </section>

      <section aria-labelledby="event-heading" className={CARD}>
        <h2 id="event-heading" className="text-base font-bold text-slate-900">Record a tyre event</h2>
        {tyres.some((t) => t.status !== 'retired') ? (
          <form onSubmit={onEvent} noValidate className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="tyre-event-tyre" className="block text-sm font-medium text-slate-800">Tyre *</label>
              <select
                id="tyre-event-tyre"
                className={INPUT}
                value={eventTyre}
                onChange={(e) => {
                  const next = tyres.find((t) => t.id === e.target.value)
                  setEventTyre(e.target.value)
                  setEventForm((prev) => ({
                    ...prev,
                    event: '',
                    truckId: next?.truck_id ?? '',
                    position: next?.position ?? '',
                  }))
                  setEventErrors({})
                  setEventRefusal(null)
                }}
              >
                <option value="">Choose a tyre</option>
                {tyres.filter((t) => t.status !== 'retired').map((t) => (
                  <option key={t.id} value={t.id}>{t.serial_no} · {STATUS_STYLE[t.status].label}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="tyre-event-event" className="block text-sm font-medium text-slate-800">What happened *</label>
              <select
                id="tyre-event-event"
                className={INPUT}
                value={eventForm.event}
                disabled={!selectedTyre}
                onChange={(e) => setEventForm((prev) => ({ ...prev, event: e.target.value }))}
                aria-invalid={!!eventErrors.event}
                aria-describedby={eventErrors.event ? 'tyre-event-event-error' : undefined}
              >
                <option value="">Choose an event</option>
                {eventOptions.map((ev) => (
                  <option key={ev} value={ev}>{TYRE_EVENT_LABEL[ev]}</option>
                ))}
              </select>
              <FieldError id="tyre-event-event-error" message={eventErrors.event} />
            </div>
            <div>
              <label htmlFor="tyre-event-truckId" className="block text-sm font-medium text-slate-800">Truck</label>
              <select id="tyre-event-truckId" className={INPUT} value={eventForm.truckId} onChange={(e) => setEventForm((prev) => ({ ...prev, truckId: e.target.value }))} aria-invalid={!!eventErrors.truckId} aria-describedby={eventErrors.truckId ? 'tyre-event-truckId-error' : undefined}>
                <option value="">Choose a truck</option>
                {trucks.map((t) => (
                  <option key={t.id} value={t.id}>{t.rc_number}</option>
                ))}
              </select>
              <FieldError id="tyre-event-truckId-error" message={eventErrors.truckId} />
            </div>
            {needsPosition && (
              <div className="sm:col-span-2">
                <p id="tyre-event-position-label" className="block text-sm font-medium text-slate-800">Position *</p>
                <TyrePositionPicker
                  key={eventForm.truckId || 'no-truck'}
                  id="tyre-event-position"
                  labelId="tyre-event-position-label"
                  value={eventForm.position}
                  onChange={(position) => setEventForm((prev) => ({ ...prev, position }))}
                  occupied={occupiedPositions}
                  invalid={!!eventErrors.position}
                  describedBy={eventErrors.position ? 'tyre-event-position-error' : undefined}
                />
                <FieldError id="tyre-event-position-error" message={eventErrors.position} />
              </div>
            )}
            <div>
              <label htmlFor="tyre-event-odometerKm" className="block text-sm font-medium text-slate-800">Odometer (km)</label>
              <input id="tyre-event-odometerKm" inputMode="numeric" className={INPUT} value={eventForm.odometerKm} onChange={(e) => setEventForm((prev) => ({ ...prev, odometerKm: e.target.value }))} aria-invalid={!!eventErrors.odometerKm} aria-describedby={eventErrors.odometerKm ? 'tyre-event-odometerKm-error' : undefined} />
              <FieldError id="tyre-event-odometerKm-error" message={eventErrors.odometerKm} />
            </div>
            <div>
              <label htmlFor="tyre-event-eventOn" className="block text-sm font-medium text-slate-800">Date *</label>
              <input id="tyre-event-eventOn" type="date" max={today} className={INPUT} value={eventForm.eventOn} onChange={(e) => setEventForm((prev) => ({ ...prev, eventOn: e.target.value }))} aria-invalid={!!eventErrors.eventOn} aria-describedby={eventErrors.eventOn ? 'tyre-event-eventOn-error' : undefined} />
              <FieldError id="tyre-event-eventOn-error" message={eventErrors.eventOn} />
            </div>
            <div>
              <label htmlFor="tyre-event-notes" className="block text-sm font-medium text-slate-800">Notes</label>
              <input id="tyre-event-notes" className={INPUT} value={eventForm.notes} onChange={(e) => setEventForm((prev) => ({ ...prev, notes: e.target.value }))} aria-invalid={!!eventErrors.notes} aria-describedby={eventErrors.notes ? 'tyre-event-notes-error' : undefined} />
              <FieldError id="tyre-event-notes-error" message={eventErrors.notes} />
            </div>
            <div className="sm:col-span-2 space-y-2">
              {eventRefusal && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{eventRefusal}</p>}
              <button type="submit" disabled={submitting || !selectedTyre} className={PRIMARY_BUTTON} aria-busy={submitting}>
                {submitting ? 'Saving…' : 'Save event'}
              </button>
            </div>
          </form>
        ) : (
          <p className="text-sm text-slate-700">Add a tyre below before recording an event.</p>
        )}
      </section>

      <section aria-labelledby="add-tyre-heading" className={CARD}>
        <h2 id="add-tyre-heading" className="text-base font-bold text-slate-900">Add a tyre to stock</h2>
        <form onSubmit={onAdd} noValidate className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="tyre-serialNo" className="block text-sm font-medium text-slate-800">Serial number *</label>
            <input id="tyre-serialNo" className={INPUT} value={addForm.serialNo} onChange={(e) => setAddForm((p) => ({ ...p, serialNo: e.target.value }))} aria-invalid={!!addErrors.serialNo} aria-describedby={addErrors.serialNo ? 'tyre-serialNo-error' : undefined} />
            <FieldError id="tyre-serialNo-error" message={addErrors.serialNo} />
          </div>
          <div>
            <label htmlFor="tyre-brand" className="block text-sm font-medium text-slate-800">Brand *</label>
            <input id="tyre-brand" className={INPUT} value={addForm.brand} onChange={(e) => setAddForm((p) => ({ ...p, brand: e.target.value }))} aria-invalid={!!addErrors.brand} aria-describedby={addErrors.brand ? 'tyre-brand-error' : undefined} />
            <FieldError id="tyre-brand-error" message={addErrors.brand} />
          </div>
          <div>
            <label htmlFor="tyre-size" className="block text-sm font-medium text-slate-800">Size *</label>
            <input id="tyre-size" className={INPUT} placeholder="295/80R22.5" value={addForm.size} onChange={(e) => setAddForm((p) => ({ ...p, size: e.target.value }))} aria-invalid={!!addErrors.size} aria-describedby={addErrors.size ? 'tyre-size-error' : undefined} />
            <FieldError id="tyre-size-error" message={addErrors.size} />
          </div>
          <div>
            <label htmlFor="tyre-purchaseDate" className="block text-sm font-medium text-slate-800">Purchase date *</label>
            <input id="tyre-purchaseDate" type="date" max={today} className={INPUT} value={addForm.purchaseDate} onChange={(e) => setAddForm((p) => ({ ...p, purchaseDate: e.target.value }))} aria-invalid={!!addErrors.purchaseDate} aria-describedby={addErrors.purchaseDate ? 'tyre-purchaseDate-error' : undefined} />
            <FieldError id="tyre-purchaseDate-error" message={addErrors.purchaseDate} />
          </div>
          <div>
            <label htmlFor="tyre-cost" className="block text-sm font-medium text-slate-800">Cost (₹) *</label>
            <input id="tyre-cost" inputMode="decimal" className={INPUT} value={addForm.cost} onChange={(e) => setAddForm((p) => ({ ...p, cost: e.target.value }))} aria-invalid={!!addErrors.cost} aria-describedby={addErrors.cost ? 'tyre-cost-error' : undefined} />
            <FieldError id="tyre-cost-error" message={addErrors.cost} />
          </div>
          <div className="sm:col-span-2 space-y-2">
            {addRefusal && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{addRefusal}</p>}
            <button type="submit" disabled={submitting} className={PRIMARY_BUTTON} aria-busy={submitting}>
              {submitting ? 'Saving…' : 'Add tyre'}
            </button>
          </div>
        </form>
      </section>
    </div>
  )
}
