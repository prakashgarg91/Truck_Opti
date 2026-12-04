import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { AlertTriangle, CheckCircle2, PackageCheck, RefreshCw, WifiOff } from 'lucide-react'
import {
  deliverDriverConsignment,
  listDriverTripConsignments,
  type DriverTripConsignment,
} from '../../services/driverConsignmentApi'
import { CONDITION_LABELS, DELIVERY_CONDITIONS, type DeliveryCondition } from '../../lib/deliveryProof'

/** Shared keyboard-focus styling, same as the trip page. */
const FOCUS_RING = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900'

const INPUT_CLASS =
  `w-full min-h-[48px] rounded-xl border-2 border-slate-200 bg-slate-50 px-3 py-2 text-base text-slate-800 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none dark:border-slate-600 dark:bg-slate-700 dark:text-slate-100 dark:placeholder:text-slate-500 disabled:opacity-60 ${FOCUS_RING}`

const OFFLINE_MESSAGE = 'You are offline. Your entry is kept. Tap Record delivery again when you are back online.'

function newIdempotencyKey(): string {
  const c = globalThis.crypto as Crypto | undefined
  if (c && typeof c.randomUUID === 'function') return `drv-dlv-${c.randomUUID()}`
  return `drv-dlv-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function formatTime(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })
}

function routeText(sites: { label: string; city: string }[]): string {
  return sites.map((s) => (s.city ? `${s.label}, ${s.city}` : s.label)).join('; ') || 'Not stated'
}

interface PanelProps {
  jobOfferId: string
}

/**
 * Delivery proof on the driver's trip (#70). Shows nothing when the trip carries no LR, so trips without a
 * consignment keep their existing flow. The driver never sees the receiver's code: the driver types only what
 * the receiver says.
 */
export default function ConsignmentDeliveryPanel({ jobOfferId }: PanelProps) {
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [consignments, setConsignments] = useState<DriverTripConsignment[]>([])

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    const result = await listDriverTripConsignments(jobOfferId)
    if (result.ok) {
      setConsignments(result.consignments)
    } else {
      setConsignments([])
      setLoadError(result.message)
    }
    setLoading(false)
  }, [jobOfferId])

  useEffect(() => {
    void load()
  }, [load])

  if (loading) {
    return (
      <div role="status" aria-busy="true" className="flex items-center gap-2 rounded-2xl bg-white p-4 text-sm text-slate-600 shadow-sm dark:bg-slate-800 dark:text-slate-300">
        <RefreshCw size={16} className="animate-spin" aria-hidden="true" />
        Loading delivery proof…
      </div>
    )
  }

  if (loadError) {
    return (
      <section aria-labelledby="delivery-proof-heading" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 dark:border-amber-800/40 dark:bg-amber-900/20">
        <h2 id="delivery-proof-heading" className="text-sm font-semibold text-amber-800 dark:text-amber-300">Delivery proof</h2>
        <p role="alert" className="mt-1 text-sm text-amber-800 dark:text-amber-300">{loadError}</p>
        <button
          type="button"
          onClick={() => void load()}
          className={`mt-3 min-h-[48px] rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white ${FOCUS_RING}`}
        >
          Retry
        </button>
      </section>
    )
  }

  if (consignments.length === 0) return null

  return (
    <section aria-labelledby="delivery-proof-heading" className="space-y-3">
      <div className="flex items-center gap-2">
        <PackageCheck size={18} className="text-blue-600 dark:text-blue-400" aria-hidden="true" />
        <h2 id="delivery-proof-heading" className="text-base font-bold text-slate-800 dark:text-slate-100">Delivery proof</h2>
      </div>
      {consignments.map((c) => (
        <ConsignmentCard key={c.consignmentId} jobOfferId={jobOfferId} consignment={c} onChanged={() => void load()} />
      ))}
    </section>
  )
}

interface CardProps {
  jobOfferId: string
  consignment: DriverTripConsignment
  onChanged: () => void
}

function ConsignmentCard({ jobOfferId, consignment, onChanged }: CardProps) {
  if (consignment.deliveryRecorded || consignment.status === 'delivered') {
    return (
      <div role="status" className="rounded-2xl border border-green-200 bg-green-50 p-4 dark:border-green-800/40 dark:bg-green-900/20">
        <p className="flex items-center gap-2 text-sm font-semibold text-green-800 dark:text-green-300">
          <CheckCircle2 size={16} aria-hidden="true" />
          Delivery recorded for LR {consignment.grNumber}
        </p>
      </div>
    )
  }

  if (consignment.status !== 'in_transit') {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-800">
        <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">LR {consignment.grNumber}</p>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
          The LR is not on the way yet. Ask your agency to mark it in transit before you record the delivery.
        </p>
      </div>
    )
  }

  return (
    <DeliveryForm
      key={`${consignment.consignmentId}:${consignment.version}`}
      jobOfferId={jobOfferId}
      consignment={consignment}
      onRecorded={onChanged}
    />
  )
}

interface FormProps {
  jobOfferId: string
  consignment: DriverTripConsignment
  onRecorded: () => void
}

function DeliveryForm({ jobOfferId, consignment, onRecorded }: FormProps) {
  const idBase = `cdp-${consignment.consignmentId}`
  const [receivedBy, setReceivedBy] = useState('')
  const [condition, setCondition] = useState<DeliveryCondition>('good')
  const [note, setNote] = useState('')
  const [code, setCode] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [attemptsRemaining, setAttemptsRemaining] = useState<number>(consignment.attemptsRemaining)
  const [lockedUntil, setLockedUntil] = useState<string | null>(consignment.lockedUntil)
  const [online, setOnline] = useState<boolean>(typeof navigator === 'undefined' ? true : navigator.onLine !== false)
  // One key per form: a retry after a dropped connection cannot record the delivery twice.
  const keyRef = useRef<string>(newIdempotencyKey())
  // Set when the lockout runs out, so the field opens again without a reload.
  const [lockExpired, setLockExpired] = useState(false)

  useEffect(() => {
    if (!lockedUntil) return
    const remaining = new Date(lockedUntil).getTime() - Date.now()
    if (remaining <= 0) {
      setLockExpired(true)
      return
    }
    setLockExpired(false)
    const timer = window.setTimeout(() => setLockExpired(true), remaining)
    return () => window.clearTimeout(timer)
  }, [lockedUntil])

  useEffect(() => {
    const up = () => setOnline(true)
    const down = () => setOnline(false)
    window.addEventListener('online', up)
    window.addEventListener('offline', down)
    return () => {
      window.removeEventListener('online', up)
      window.removeEventListener('offline', down)
    }
  }, [])

  const locked = lockedUntil !== null && !lockExpired && attemptsRemaining <= 0
  const noteRequired = condition !== 'good'
  const noteId = `${idBase}-note`
  const codeHintId = `${idBase}-code-hint`
  const errorId = `${idBase}-error`

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (submitting) return
    setError(null)

    const name = receivedBy.trim()
    if (!name || name.length > 120) {
      setError('Enter the name of the person who received the goods (up to 120 characters).')
      return
    }
    const trimmedNote = note.trim()
    if (noteRequired && !trimmedNote) {
      setError('Add a note saying what was damaged or short.')
      return
    }
    if (trimmedNote.length > 500) {
      setError('The note is too long. Keep it under 500 characters.')
      return
    }
    const digits = code.replace(/\s/g, '')
    if (digits && !/^[0-9]{4}$/.test(digits)) {
      setError('The delivery code is 4 digits. Check it with the receiver.')
      return
    }
    if (!online) {
      setError(OFFLINE_MESSAGE)
      return
    }

    setSubmitting(true)
    const result = await deliverDriverConsignment({
      jobOfferId,
      consignmentId: consignment.consignmentId,
      expectedVersion: consignment.version,
      idempotencyKey: keyRef.current,
      receivedBy: name,
      condition,
      note: noteRequired ? trimmedNote : trimmedNote || null,
      deliveryCode: digits || null,
    })
    setSubmitting(false)

    if (result.ok) {
      onRecorded()
      return
    }
    setError(result.message)
    if (result.attemptsRemaining !== undefined) setAttemptsRemaining(result.attemptsRemaining)
    if (result.lockedUntil !== undefined) setLockedUntil(result.lockedUntil)
    if (result.error === 'code_locked') {
      setAttemptsRemaining(0)
      setCode('')
    }
    if (result.error === 'version_conflict' || result.error === 'already_delivered' || result.error === 'not_assigned' || result.error === 'illegal_transition') {
      onRecorded()
    }
  }

  const submitLabel = submitting ? 'Recording…' : digitsEmpty(code) ? 'Record delivery without code' : 'Record delivery'

  return (
    <form
      onSubmit={onSubmit}
      aria-labelledby={`${idBase}-title`}
      noValidate
      className="space-y-4 rounded-2xl bg-white p-4 shadow-sm dark:bg-slate-800"
    >
      <div>
        <h3 id={`${idBase}-title`} className="text-sm font-semibold text-slate-800 dark:text-slate-100">
          LR {consignment.grNumber}
        </h3>
        <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
          Drop: {routeText(consignment.dropSites)}
        </p>
      </div>

      {!online && (
        <p role="status" className="flex items-center gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
          <WifiOff size={16} aria-hidden="true" />
          {OFFLINE_MESSAGE}
        </p>
      )}

      <div>
        <label htmlFor={`${idBase}-received`} className="block text-sm font-semibold text-slate-700 dark:text-slate-300">
          Name of the person who received the goods
        </label>
        <input
          id={`${idBase}-received`}
          type="text"
          autoComplete="off"
          maxLength={120}
          value={receivedBy}
          onChange={(e) => setReceivedBy(e.target.value)}
          disabled={submitting}
          className={`mt-2 ${INPUT_CLASS}`}
        />
      </div>

      <div>
        <label htmlFor={`${idBase}-condition`} className="block text-sm font-semibold text-slate-700 dark:text-slate-300">
          Condition of the goods
        </label>
        <select
          id={`${idBase}-condition`}
          value={condition}
          onChange={(e) => setCondition(e.target.value as DeliveryCondition)}
          disabled={submitting}
          className={`mt-2 ${INPUT_CLASS}`}
        >
          {DELIVERY_CONDITIONS.map((value) => (
            <option key={value} value={value}>
              {CONDITION_LABELS[value]}
            </option>
          ))}
        </select>
      </div>

      {noteRequired && (
        <div>
          <label htmlFor={noteId} className="block text-sm font-semibold text-slate-700 dark:text-slate-300">
            What was damaged or short
          </label>
          <textarea
            id={noteId}
            rows={3}
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            disabled={submitting}
            className={`mt-2 ${INPUT_CLASS} min-h-[96px]`}
          />
        </div>
      )}

      <div>
        <label htmlFor={`${idBase}-code`} className="block text-sm font-semibold text-slate-700 dark:text-slate-300">
          Delivery code from the receiver
        </label>
        <input
          id={`${idBase}-code`}
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          autoComplete="off"
          maxLength={4}
          placeholder="0000"
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 4))}
          disabled={submitting || locked}
          aria-describedby={codeHintId}
          className={`mt-2 ${INPUT_CLASS} text-center text-2xl font-bold tracking-widest`}
        />
        <p id={codeHintId} className="mt-2 text-xs text-slate-600 dark:text-slate-400">
          {locked && lockedUntil
            ? `The code is locked until ${formatTime(lockedUntil)}. Record without it if the receiver cannot give it.`
            : attemptsRemaining < 5 && attemptsRemaining > 0
              ? `${attemptsRemaining} ${attemptsRemaining === 1 ? 'try' : 'tries'} left. Ask the receiver for the 4-digit code shown on their tracking page.`
              : 'Ask the receiver for the 4-digit code shown on their tracking page. Without it the delivery is recorded as not confirmed.'}
        </p>
      </div>

      <div aria-live="assertive" id={errorId}>
        {error && (
          <p role="alert" className="flex items-start gap-2 text-sm text-red-700 dark:text-red-400">
            <AlertTriangle size={16} className="mt-0.5 flex-shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </p>
        )}
      </div>

      <button
        type="submit"
        disabled={submitting}
        aria-busy={submitting || undefined}
        aria-describedby={error ? errorId : undefined}
        className={`w-full min-h-[52px] rounded-2xl bg-green-600 px-4 py-3 text-base font-bold text-white disabled:opacity-60 ${FOCUS_RING}`}
      >
        {submitLabel}
      </button>
    </form>
  )
}

function digitsEmpty(value: string): boolean {
  return value.replace(/\s/g, '') === ''
}
