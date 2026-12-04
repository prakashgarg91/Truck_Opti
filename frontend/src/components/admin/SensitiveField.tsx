import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { adminSensitiveFieldApi, type SensitiveRevealTable } from '../../services/adminSupabaseApi'

/** How long a revealed value stays on screen before it is masked again. */
export const REVEAL_VISIBLE_SECONDS = 30

/** Longest reason an admin may enter. Matches the server-side check in admin_reveal_sensitive_field. */
export const REVEAL_REASON_MAX = 500

type Props = {
  /** Visible label of the field. It is part of the accessible names of the controls. */
  label: string
  /** Admin path: the allow-listed table for admin_reveal_sensitive_field. Not used when `reveal` is given. */
  table?: SensitiveRevealTable
  subjectId?: string
  /** Admin path: allow-listed field name on the server, for example "bank_account". */
  field?: string
  /**
   * Non-admin path (for example the agency licence reveal). Receives the reason and resolves with the full
   * value; the server audits the reveal. When given, it is used instead of the admin RPC.
   */
  reveal?: (reason: string) => Promise<string>
  /** Masked value from the server (last 4 characters). Shown until a reveal succeeds. */
  maskedValue: string
}

type State = { mode: 'masked' } | { mode: 'asking' } | { mode: 'revealed'; value: string; expiresAt: number }

const buttonClass =
  'text-xs font-semibold text-teal-700 dark:text-teal-400 rounded px-1.5 py-0.5 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 disabled:opacity-50'

const inputClass =
  'text-sm border border-slate-300 dark:border-slate-600 rounded-md px-2 py-1 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200 min-w-[12rem] focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-500'

/**
 * A sensitive value shown masked, with an audited per-field Reveal.
 * Revealing asks for a short reason, calls the server RPC, shows the full value for
 * REVEAL_VISIBLE_SECONDS, then masks it again. The full value is kept in component state only.
 */
export default function SensitiveField({ label, table, subjectId, field, reveal, maskedValue }: Props) {
  const [state, setState] = useState<State>({ mode: 'masked' })
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [secondsLeft, setSecondsLeft] = useState(REVEAL_VISIBLE_SECONDS)
  const reasonRef = useRef<HTMLInputElement>(null)
  const revealRef = useRef<HTMLButtonElement>(null)
  const restoreRevealFocus = useRef(false)
  const inputId = useId()
  const errorId = useId()

  // Countdown for a revealed value. The value is dropped from state when the time runs out.
  useEffect(() => {
    if (state.mode !== 'revealed') return

    const expiresAt = state.expiresAt
    const tick = () => {
      const remaining = Math.ceil((expiresAt - Date.now()) / 1000)
      if (remaining <= 0) {
        setState({ mode: 'masked' })
        return
      }
      setSecondsLeft(remaining)
    }

    tick()
    const intervalId = window.setInterval(tick, 1000)
    return () => window.clearInterval(intervalId)
  }, [state])

  useEffect(() => {
    if (state.mode === 'asking') reasonRef.current?.focus()
    if (state.mode === 'masked' && restoreRevealFocus.current) {
      restoreRevealFocus.current = false
      revealRef.current?.focus()
    }
  }, [state.mode])

  const startAsking = () => {
    setError(null)
    setReason('')
    setState({ mode: 'asking' })
  }

  const cancel = () => {
    setError(null)
    setReason('')
    restoreRevealFocus.current = true
    setState({ mode: 'masked' })
  }

  const hideNow = () => {
    setReason('')
    restoreRevealFocus.current = true
    setState({ mode: 'masked' })
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy) return

    const trimmed = reason.trim()
    if (trimmed.length === 0 || trimmed.length > REVEAL_REASON_MAX) {
      setError(`Enter a reason of 1 to ${REVEAL_REASON_MAX} characters.`)
      return
    }

    setBusy(true)
    setError(null)
    try {
      let value: string
      if (reveal) {
        value = await reveal(trimmed)
      } else if (table && subjectId && field) {
        value = await adminSensitiveFieldApi.reveal(table, subjectId, field, trimmed)
      } else {
        throw new Error('This value cannot be revealed here.')
      }
      setSecondsLeft(REVEAL_VISIBLE_SECONDS)
      setReason('')
      setState({ mode: 'revealed', value, expiresAt: Date.now() + REVEAL_VISIBLE_SECONDS * 1000 })
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'The value could not be revealed. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  const onFormKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      cancel()
    }
  }

  if (state.mode === 'revealed') {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono break-all">{state.value}</span>
        <span className="text-xs text-slate-500 dark:text-slate-400">Hides in {secondsLeft}s</span>
        <button type="button" onClick={hideNow} aria-label={`Hide ${label} now`} className={buttonClass}>
          Hide
        </button>
      </div>
    )
  }

  if (state.mode === 'asking') {
    return (
      <form
        onSubmit={submit}
        onKeyDown={onFormKeyDown}
        aria-label={`Reveal ${label}`}
        className="flex flex-wrap items-end gap-2"
      >
        <div className="flex flex-col gap-1">
          <label htmlFor={inputId} className="text-xs text-slate-600 dark:text-slate-400">
            Reason for revealing {label}
          </label>
          <input
            id={inputId}
            ref={reasonRef}
            type="text"
            value={reason}
            maxLength={REVEAL_REASON_MAX}
            autoComplete="off"
            onChange={(event) => setReason(event.target.value)}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            className={inputClass}
          />
        </div>
        <button type="submit" disabled={busy} className={buttonClass}>
          {busy ? 'Revealing...' : 'Reveal'}
        </button>
        <button type="button" onClick={cancel} className={buttonClass}>
          Cancel
        </button>
        {error && (
          <p id={errorId} role="alert" className="w-full text-xs text-red-600 dark:text-red-400">
            {error}
          </p>
        )}
      </form>
    )
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="font-mono break-all">{maskedValue}</span>
      <button ref={revealRef} type="button" onClick={startAsking} aria-label={`Reveal ${label}`} className={buttonClass}>
        Reveal
      </button>
    </div>
  )
}
