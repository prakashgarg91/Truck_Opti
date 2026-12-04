import { useEffect, useId, useState } from 'react'
import type { FormEvent } from 'react'
import { ChevronDown, ChevronUp, Users } from 'lucide-react'
import {
  agencyConsignmentsApi,
  readConsignee,
  setConsignee,
  trackingLinkUrl,
} from '../../services/agencyConsignmentsApi'
import { WhatsAppUpdateControl } from '../WhatsAppUpdateControl'
import type { MessagingConsentRow } from '../../services/messagingConsentApi'
import { buildTripMessage } from '../../lib/whatsappLink'
import { checkConsigneeDraft, consigneeEditable, formatConsigneePhone, CONSIGNEE_NAME_MAX } from '../../lib/consignee'

/**
 * The consignee of one LR (#70 follow-up). Collapsed by default: opening it reads the consignee
 * (dispatcher, fleet manager or finance), and the staff who may share the tracking link also
 * get that link for the WhatsApp message. Staff who may edit can save the name and phone until
 * the goods are delivered. The WhatsApp control is the same consent-gated control the drivers use.
 * The message names only the LR, the route labels, the status and the tracking link.
 */

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900'

export interface ConsigneePanelProps {
  consignmentId: string
  grNumber: string
  status: string
  version: number
  /** Pickup and drop site labels from the order (not cities: the route read carries labels). */
  pickupLabel?: string | null
  dropLabel?: string | null
  /** dispatcher, fleet manager or finance. Viewers see that the details are not shown for their role. */
  canRead: boolean
  /** dispatcher or fleet manager: edit the consignee and share the tracking link. */
  canManage: boolean
  consents: readonly MessagingConsentRow[]
  onConsentChanged: () => void | Promise<void>
  /** Called after a save so the page reloads the consignment (and its version). */
  onSaved: () => void | Promise<void>
}

interface LoadedConsignee {
  name: string | null
  phone: string | null
}

export function ConsigneePanel(props: ConsigneePanelProps) {
  const { consignmentId, grNumber, status, version, pickupLabel, dropLabel, canRead, canManage, consents } = props
  const [open, setOpen] = useState(false)
  const [loaded, setLoaded] = useState<LoadedConsignee | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [trackingUrl, setTrackingUrl] = useState<string | undefined>(undefined)
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<{ field?: 'name' | 'phone'; text: string } | null>(null)
  const [saved, setSaved] = useState(false)
  const idPrefix = useId()
  const editable = canManage && consigneeEditable(status)

  // Read the consignee and, for staff who may share it, the tracking link. Only once the panel is open.
  useEffect(() => {
    if (!open || !canRead) return
    let cancelled = false
    setLoadError(null)
    readConsignee(consignmentId)
      .then((result) => {
        if (cancelled) return
        if (result.ok) {
          setLoaded({ name: result.name, phone: result.phone })
          setName(result.name ?? '')
          setPhone(result.phone ? formatConsigneePhone(result.phone) : '')
        } else {
          setLoadError(result.message)
        }
      })
      .catch(() => {
        if (!cancelled) setLoadError('Failed to load the consignee.')
      })
    return () => {
      cancelled = true
    }
  }, [open, canRead, consignmentId])

  useEffect(() => {
    if (!open || !canManage) return
    let cancelled = false
    agencyConsignmentsApi
      .getTrackingLinkToken(consignmentId)
      .then((result) => {
        if (cancelled || !result.ok) return
        try {
          setTrackingUrl(trackingLinkUrl(result.token))
        } catch {
          setTrackingUrl(undefined)
        }
      })
      .catch(() => {
        if (!cancelled) setTrackingUrl(undefined)
      })
    return () => {
      cancelled = true
    }
  }, [open, canManage, consignmentId])

  const handleSave = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (saving) return
    setSaved(false)
    const check = checkConsigneeDraft({ name, phone })
    if (!check.ok) {
      setSaveError({ field: check.field, text: check.message })
      return
    }
    setSaving(true)
    setSaveError(null)
    try {
      const result = await setConsignee({
        consignmentId,
        name: check.name,
        phone: check.phone,
        expectedVersion: version,
      })
      if (!result.ok) {
        setSaveError({ text: result.message })
        return
      }
      setLoaded({ name: check.name, phone: check.phone })
      setPhone(check.phone ? formatConsigneePhone(check.phone) : '')
      setSaved(true)
      await props.onSaved()
    } catch (e) {
      setSaveError({ text: e instanceof Error ? e.message : 'Failed to save the consignee.' })
    } finally {
      setSaving(false)
    }
  }

  const nameId = `${idPrefix}-name`
  const phoneId = `${idPrefix}-phone`
  const errorId = `${idPrefix}-error`

  let message: string | null = null
  let messageError: string | null = null
  if (loaded?.phone) {
    try {
      message = buildTripMessage({
        grNumber,
        pickupCity: pickupLabel ?? undefined,
        dropCity: dropLabel ?? undefined,
        status,
        trackingUrl,
      })
    } catch (e) {
      messageError = e instanceof Error ? e.message : 'This update cannot be built from the LR details.'
    }
  }

  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-3" data-testid={`consignee-panel-${consignmentId}`}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={`${idPrefix}-body`}
        data-testid={`consignee-toggle-${consignmentId}`}
        className={`flex min-h-[44px] w-full items-center justify-between gap-2 rounded-lg text-left text-sm font-semibold text-slate-900 ${FOCUS_RING}`}
      >
        <span className="flex items-center gap-2">
          <Users size={16} aria-hidden="true" />
          Consignee and WhatsApp
        </span>
        {open ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
      </button>

      {open && (
        <div id={`${idPrefix}-body`} className="space-y-3">
          {!canRead && (
            <p className="text-sm text-slate-700">The consignee details are not shown for your staff role.</p>
          )}

          {canRead && loadError && (
            <p role="alert" className="text-sm text-red-800">{loadError}</p>
          )}

          {canRead && !loadError && !loaded && (
            <p role="status" className="text-sm text-slate-600">Loading the consignee…</p>
          )}

          {canRead && loaded && (
            <div className="space-y-1 text-sm text-slate-800">
              <p>
                <span className="font-medium">Consignee: </span>
                {loaded.name ?? 'Not named yet'}
              </p>
              <p>
                <span className="font-medium">WhatsApp number: </span>
                {loaded.phone ? formatConsigneePhone(loaded.phone) : 'Not saved yet'}
              </p>
            </div>
          )}

          {canRead && editable && loaded && (
            <form onSubmit={handleSave} className="space-y-3" aria-label={`Edit the consignee of ${grNumber}`}>
              <div>
                <label htmlFor={nameId} className="block text-sm font-medium text-slate-800">
                  Consignee name (optional)
                </label>
                <input
                  id={nameId}
                  type="text"
                  value={name}
                  maxLength={CONSIGNEE_NAME_MAX}
                  onChange={(e) => setName(e.target.value)}
                  aria-invalid={saveError?.field === 'name'}
                  aria-describedby={saveError ? errorId : undefined}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-900"
                />
              </div>
              <div>
                <label htmlFor={phoneId} className="block text-sm font-medium text-slate-800">
                  WhatsApp number (optional)
                </label>
                <input
                  id={phoneId}
                  type="tel"
                  inputMode="tel"
                  autoComplete="off"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="e.g. 98200 11122"
                  aria-invalid={saveError?.field === 'phone'}
                  aria-describedby={saveError ? errorId : undefined}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-900"
                />
                <p className="mt-1 text-xs text-slate-600">An Indian mobile number, or a number with its country code.</p>
              </div>
              {saveError && (
                <p id={errorId} role="alert" className="text-xs text-red-800">{saveError.text}</p>
              )}
              {saved && !saveError && <p role="status" className="text-xs text-green-800">Consignee saved.</p>}
              <button
                type="submit"
                disabled={saving}
                className={`min-h-[44px] rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60 ${FOCUS_RING}`}
              >
                {saving ? 'Saving…' : 'Save consignee'}
              </button>
            </form>
          )}

          {canManage && !editable && loaded && (
            <p className="text-xs text-slate-600">The consignee is locked now that the goods are delivered or the LR is closed.</p>
          )}

          {canRead && loaded && loaded.phone && message && (
            <WhatsAppUpdateControl
              idPrefix={`consignee-${consignmentId}`}
              phone={loaded.phone}
              subjectType="client"
              purpose="trip"
              message={message}
              consents={consents}
              canManage={canManage}
              onChanged={props.onConsentChanged}
            />
          )}

          {canRead && loaded && loaded.phone && messageError && (
            <p role="alert" className="text-xs text-red-800">{messageError}</p>
          )}
        </div>
      )}
    </div>
  )
}

export default ConsigneePanel
