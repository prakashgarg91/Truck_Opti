import { useRef, useState } from 'react'

/**
 * MONEY-4: the "Reverse" action on a ledger row (an invoice receipt, a vendor payment or a driver advance recovery).
 * It asks for a reason, then calls onReverse. The server adds a reversal entry; the original stays.
 *
 * onReverse returns null on success, or the plain refusal message to show in place. One request key is kept for an
 * unchanged retry of the same reason, so a retry after a lost reply cannot reverse twice.
 */
export interface ReverseEntryControlProps {
  /** What is being reversed, for the button's accessible name, e.g. "payment of ₹500.00". */
  entryLabel: string
  /** A stable id for the row, used for the reason field's id. */
  idPrefix: string
  disabled?: boolean
  onReverse: (reason: string, idempotencyKey: string) => Promise<string | null>
}

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900'
const SECONDARY_BTN = `min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm font-semibold text-slate-800 disabled:opacity-60 ${FOCUS_RING}`

export function ReverseEntryControl({ entryLabel, idPrefix, disabled = false, onReverse }: ReverseEntryControlProps) {
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [refusal, setRefusal] = useState<string | null>(null)
  const intent = useRef<{ reason: string; key: string } | null>(null)
  const fieldId = `reverse-reason-${idPrefix}`

  const close = () => {
    setOpen(false)
    setReason('')
    setRefusal(null)
    intent.current = null
  }

  const confirm = async () => {
    const trimmed = reason.trim()
    if (trimmed === '') {
      setRefusal('Enter a reason for the reversal.')
      return
    }
    if (!intent.current || intent.current.reason !== trimmed) intent.current = { reason: trimmed, key: crypto.randomUUID() }
    setBusy(true)
    setRefusal(null)
    try {
      const message = await onReverse(trimmed, intent.current.key)
      if (message === null) close()
      else setRefusal(message)
    } finally {
      setBusy(false)
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={disabled}
        aria-label={`Reverse ${entryLabel}`}
        className={`${SECONDARY_BTN} text-red-800`}
      >
        Reverse
      </button>
    )
  }

  return (
    <div className="w-full space-y-2 rounded-xl border border-red-200 bg-red-50/40 p-2">
      <label htmlFor={fieldId} className="block text-sm font-medium text-slate-800">
        Why are you reversing this entry?
      </label>
      <textarea
        id={fieldId}
        value={reason}
        maxLength={300}
        rows={2}
        onChange={(e) => setReason(e.target.value)}
        disabled={busy}
        className={`w-full rounded-xl border border-slate-300 px-3 py-2 text-sm ${FOCUS_RING}`}
      />
      <p className="text-xs text-slate-600">The original entry stays. A reversal entry for the same amount is added.</p>
      {refusal && (
        <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-2 text-sm text-red-800">
          {refusal}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={confirm}
          disabled={busy}
          className={`min-h-[44px] rounded-xl bg-red-700 px-3 text-sm font-semibold text-white disabled:opacity-60 ${FOCUS_RING}`}
        >
          {busy ? 'Reversing…' : 'Confirm reverse'}
        </button>
        <button type="button" onClick={close} disabled={busy} className={SECONDARY_BTN}>
          Keep it
        </button>
      </div>
    </div>
  )
}
