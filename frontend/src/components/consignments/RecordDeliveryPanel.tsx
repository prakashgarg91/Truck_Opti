import { useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { logger } from '../../utils/logger'
import { toUserFacingErrorMessage } from '../../utils/userFacingError'
import { agencyConsignmentsApi } from '../../services/agencyConsignmentsApi'
import { CONDITION_LABELS, DELIVERY_CONDITIONS, type DeliveryCondition } from '../../lib/deliveryProof'

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900'

interface RecordDeliveryPanelProps {
  consignmentId: string
  grNumber: string
  version: number
  onDone: () => void | Promise<void>
  onCancel: () => void
}

/**
 * Records the delivery of an LR in transit (#70 item 3): who received it, the goods' condition and,
 * when the receiver gives it, the 4-digit delivery code from their tracking page.
 */
export default function RecordDeliveryPanel({ consignmentId, grNumber, version, onDone, onCancel }: RecordDeliveryPanelProps) {
  const [receivedBy, setReceivedBy] = useState('')
  const [condition, setCondition] = useState<DeliveryCondition>('good')
  const [note, setNote] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  // One key per attempt: a request that failed in transit is retried with the same key; any answer
  // (saved or refused) starts a new key next time.
  const key = useRef<string | null>(null)
  const prefix = `delivery-${consignmentId}`

  useEffect(() => {
    document.getElementById(`${prefix}-received-by`)?.focus()
  }, [prefix])

  const noteNeeded = condition !== 'good'

  const submit = async () => {
    setMessage(null)
    const name = receivedBy.trim()
    if (!name) {
      setMessage('Enter the name of the person who received the goods.')
      return
    }
    if (noteNeeded && !note.trim()) {
      setMessage('Add a note saying what was damaged or short.')
      return
    }
    const cleanCode = code.replace(/\s/g, '')
    if (cleanCode && !/^[0-9]{4}$/.test(cleanCode)) {
      setMessage('The delivery code is 4 digits.')
      return
    }
    key.current ??= crypto.randomUUID()
    setBusy(true)
    try {
      const result = await agencyConsignmentsApi.recordDelivery({
        consignmentId,
        expectedVersion: version,
        idempotencyKey: key.current,
        receivedBy: name,
        condition,
        note: note.trim() || null,
        deliveryCode: cleanCode || null,
      })
      key.current = null
      if (result.ok) {
        toast.success(result.codeConfirmed ? 'Delivery recorded, code confirmed' : 'Delivery recorded')
        await onDone()
      } else {
        setMessage(result.message)
      }
    } catch (e) {
      logger.error('[RecordDeliveryPanel] record failed:', e)
      setMessage(toUserFacingErrorMessage(e, 'Failed to record the delivery'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      aria-label={`Record delivery for ${grNumber}`}
      data-testid={`${prefix}-form`}
      className="space-y-3 rounded-xl border border-indigo-200 bg-indigo-50 p-3"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <div>
        <label htmlFor={`${prefix}-received-by`} className="block text-sm font-medium text-slate-900">
          Received by
        </label>
        <input
          id={`${prefix}-received-by`}
          value={receivedBy}
          onChange={(e) => setReceivedBy(e.target.value)}
          maxLength={120}
          autoComplete="off"
          className={`mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm ${FOCUS_RING}`}
        />
      </div>

      <fieldset>
        <legend className="text-sm font-medium text-slate-900">Condition of the goods</legend>
        <div className="mt-1 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          {DELIVERY_CONDITIONS.map((c) => (
            <label key={c} className="flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900">
              <input
                type="radio"
                name={`${prefix}-condition`}
                value={c}
                checked={condition === c}
                onChange={() => setCondition(c)}
                className={FOCUS_RING}
              />
              {CONDITION_LABELS[c]}
            </label>
          ))}
        </div>
      </fieldset>

      <div>
        <label htmlFor={`${prefix}-note`} className="block text-sm font-medium text-slate-900">
          Note{' '}
          <span className="font-normal text-slate-700">
            {noteNeeded ? '(needed: what was damaged or short)' : '(optional, up to 500 characters)'}
          </span>
        </label>
        <textarea
          id={`${prefix}-note`}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={500}
          rows={2}
          className={`mt-1 w-full rounded-xl border border-slate-300 p-2 text-sm ${FOCUS_RING}`}
        />
      </div>

      <div>
        <label htmlFor={`${prefix}-code`} className="block text-sm font-medium text-slate-900">
          Receiver's delivery code <span className="font-normal text-slate-700">(optional, 4 digits)</span>
        </label>
        <p id={`${prefix}-code-help`} className="text-xs text-slate-700">
          The receiver sees this code on their tracking page and gives it to the driver when the goods arrive. With the code,
          the proof of delivery says the receiver confirmed it.
        </p>
        <input
          id={`${prefix}-code`}
          value={code}
          onChange={(e) => setCode(e.target.value)}
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={9}
          aria-describedby={`${prefix}-code-help`}
          className={`mt-1 min-h-[44px] w-40 rounded-xl border border-slate-300 px-3 text-sm tracking-widest ${FOCUS_RING}`}
        />
      </div>

      {message && (
        <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          {message}
        </p>
      )}

      <div className="flex flex-col gap-2 sm:flex-row">
        <button
          type="submit"
          disabled={busy}
          className={`min-h-[44px] rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white disabled:opacity-60 ${FOCUS_RING}`}
        >
          {busy ? 'Saving…' : 'Record delivery'}
        </button>
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className={`min-h-[44px] rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-800 ${FOCUS_RING}`}
        >
          Cancel
        </button>
      </div>
    </form>
  )
}
