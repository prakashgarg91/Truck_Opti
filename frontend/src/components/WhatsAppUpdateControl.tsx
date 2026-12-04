import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent } from 'react'
import { MessageCircle } from 'lucide-react'
import {
  CONSENT_SOURCE_LABELS,
  messagingConsentApi,
  type MessagingConsentRow,
  type MessagingConsentSource,
  type MessagingPurpose,
  type MessagingSubjectType,
} from '../services/messagingConsentApi'
import { buildWaLink, normaliseIndianPhone } from '../lib/whatsappLink'

/**
 * "Send WhatsApp update" for one phone number (#70 item 2, step 1).
 *
 * Opens a wa.me link in a new tab; the staff member taps send in WhatsApp. Nothing is sent by the app.
 * Without an active consent row for this number and purpose the button stays disabled, and a
 * "Record consent first" action opens a small dialog. Revoking is available to staff who may write.
 */

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900'

const SUBJECT_WORD: Record<MessagingSubjectType, string> = { driver: 'driver', client: 'client' }

export interface WhatsAppUpdateControlProps {
  phone: string
  subjectType: MessagingSubjectType
  purpose: MessagingPurpose
  /** Text already built from the record's facts (see buildTripMessage / buildDriverNoticeMessage). */
  message: string
  /** Consent rows the caller can read (the page loads them once). */
  consents: readonly MessagingConsentRow[]
  /** Dispatcher, fleet manager or owner. Other staff see the state but cannot record or revoke. */
  canManage: boolean
  /** Called after a consent is recorded or revoked so the page reloads its rows. */
  onChanged: () => void | Promise<void>
  /** Unique prefix for element ids when several controls share a page. */
  idPrefix: string
}

export function WhatsAppUpdateControl(props: WhatsAppUpdateControlProps) {
  const { phone, subjectType, purpose, message, consents, canManage, onChanged, idPrefix } = props
  const e164 = normaliseIndianPhone(phone)
  const active = messagingConsentApi.activeConsentFor(consents as MessagingConsentRow[], phone, purpose)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [revoking, setRevoking] = useState(false)
  const [revokeError, setRevokeError] = useState<string | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const hintId = useId()

  if (!e164) {
    return (
      <p className="text-xs text-amber-800 dark:text-amber-300" id={`${idPrefix}-invalid`}>
        This number cannot be used for WhatsApp. Check the number first.
      </p>
    )
  }

  const handleRevoke = async () => {
    if (!active) return
    setRevoking(true)
    setRevokeError(null)
    try {
      const result = await messagingConsentApi.revokeConsent(active.id)
      if (!result.ok) {
        setRevokeError(
          result.error === 'forbidden_scope'
            ? 'Your staff role cannot change consent. Ask the agency owner.'
            : 'Consent could not be revoked. Try again.'
        )
        return
      }
      await onChanged()
    } finally {
      setRevoking(false)
    }
  }

  return (
    <div className="space-y-2" data-testid={`${idPrefix}-whatsapp`}>
      {active ? (
        <a
          href={buildWaLink(phone, message)}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Send WhatsApp update to ${subjectType} at ${e164}, opens WhatsApp in a new tab`}
          className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-green-600 px-3 py-2 text-xs font-semibold text-white hover:bg-green-700 ${FOCUS_RING}`}
        >
          <MessageCircle size={14} aria-hidden="true" />
          Send WhatsApp update
        </a>
      ) : (
        <>
          <button
            type="button"
            disabled
            aria-describedby={hintId}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-slate-200 px-3 py-2 text-xs font-semibold text-slate-500 disabled:cursor-not-allowed dark:bg-slate-700 dark:text-slate-400"
          >
            <MessageCircle size={14} aria-hidden="true" />
            Send WhatsApp update
          </button>
          <p id={hintId} className="text-xs text-slate-600 dark:text-slate-400">
            {canManage
              ? `Record consent first. The ${SUBJECT_WORD[subjectType]} must agree to WhatsApp updates.`
              : `No consent on file. Ask a dispatcher or fleet manager to record consent first.`}
          </p>
          {canManage && (
            <button
              ref={triggerRef}
              type="button"
              onClick={() => setDialogOpen(true)}
              aria-label={`Record WhatsApp consent for ${subjectType} at ${e164}`}
              className={`inline-flex min-h-[44px] items-center rounded-xl border border-indigo-300 px-3 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-50 dark:border-indigo-700 dark:text-indigo-300 dark:hover:bg-indigo-900/30 ${FOCUS_RING}`}
            >
              Record consent first
            </button>
          )}
        </>
      )}

      {active && canManage && (
        <button
          type="button"
          onClick={handleRevoke}
          disabled={revoking}
          aria-label={`Revoke WhatsApp consent for ${subjectType} at ${e164}`}
          className={`inline-flex min-h-[44px] items-center rounded-xl border border-red-200 px-3 py-2 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-60 dark:border-red-800/40 dark:text-red-400 ${FOCUS_RING}`}
        >
          {revoking ? 'Revoking…' : 'Revoke consent'}
        </button>
      )}

      {revokeError && (
        <p role="alert" className="text-xs text-red-700 dark:text-red-400">
          {revokeError}
        </p>
      )}

      {dialogOpen && (
        <ConsentDialog
          phone={e164}
          subjectType={subjectType}
          purpose={purpose}
          idPrefix={idPrefix}
          onClose={() => {
            setDialogOpen(false)
            triggerRef.current?.focus()
          }}
          onSaved={async () => {
            setDialogOpen(false)
            await onChanged()
            triggerRef.current?.focus()
          }}
        />
      )}
    </div>
  )
}

interface ConsentDialogProps {
  phone: string
  subjectType: MessagingSubjectType
  purpose: MessagingPurpose
  idPrefix: string
  onClose: () => void
  onSaved: () => void | Promise<void>
}

function ConsentDialog({ phone, subjectType, purpose, idPrefix, onClose, onSaved }: ConsentDialogProps) {
  const [source, setSource] = useState<MessagingConsentSource | ''>('')
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const sourceRef = useRef<HTMLSelectElement>(null)
  const titleId = useId()
  const errorId = useId()

  useEffect(() => {
    sourceRef.current?.focus()
  }, [])

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && !busy) onClose()
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!source || !confirmed || busy) return
    setBusy(true)
    setError(null)
    try {
      const result = await messagingConsentApi.recordConsent({ phone, subjectType, purpose, source })
      if (!result.ok) {
        setError(
          result.error === 'forbidden_scope'
            ? 'Your staff role cannot record consent. Ask the agency owner.'
            : result.error === 'invalid_phone'
              ? 'This number cannot be used for WhatsApp.'
              : 'Consent could not be saved. Try again.'
        )
        return
      }
      await onSaved()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50 p-4 sm:items-center" onKeyDown={handleKeyDown}>
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={error ? errorId : undefined} className="w-full max-w-sm rounded-2xl bg-white p-4 shadow-xl dark:bg-slate-800">
        <h2 id={titleId} className="text-base font-bold text-slate-900 dark:text-slate-100">
          Record WhatsApp consent
        </h2>
        <p className="mt-1 text-sm text-slate-700 dark:text-slate-300">
          The {SUBJECT_WORD[subjectType]} at {phone} agrees to trip updates on WhatsApp. An update is sent only when you tap send in WhatsApp.
        </p>
        <form onSubmit={handleSubmit} className="mt-3 space-y-3">
          <div>
            <label htmlFor={`${idPrefix}-consent-source`} className="block text-sm font-medium text-slate-800 dark:text-slate-200">
              How was consent given?
            </label>
            <select
              ref={sourceRef}
              id={`${idPrefix}-consent-source`}
              value={source}
              onChange={(e) => setSource(e.target.value as MessagingConsentSource | '')}
              required
              className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-900"
            >
              <option value="">Choose a source</option>
              {(Object.keys(CONSENT_SOURCE_LABELS) as MessagingConsentSource[]).map((key) => (
                <option key={key} value={key}>
                  {CONSENT_SOURCE_LABELS[key]}
                </option>
              ))}
            </select>
          </div>
          <label className="flex min-h-[44px] items-start gap-2 text-sm text-slate-800 dark:text-slate-200">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
              className="mt-1 h-4 w-4"
            />
            <span>I confirm the {SUBJECT_WORD[subjectType]} agreed to this.</span>
          </label>
          {error && (
            <p id={errorId} role="alert" className="text-xs text-red-700 dark:text-red-400">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              disabled={busy}
              className={`min-h-[44px] rounded-xl border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 disabled:opacity-60 dark:border-slate-600 dark:text-slate-200 ${FOCUS_RING}`}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!source || !confirmed || busy}
              className={`min-h-[44px] rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60 ${FOCUS_RING}`}
            >
              {busy ? 'Saving…' : 'Save consent'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
