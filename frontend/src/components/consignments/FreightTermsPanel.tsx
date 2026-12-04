import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ChevronDown, ChevronUp, Wallet } from 'lucide-react'
import { formatPaise } from '../../lib/rupees'
import {
  COLLECTION_MODES,
  COLLECTION_MODE_LABEL,
  FREIGHT_TERMS,
  FREIGHT_TERMS_LABEL,
  checkCollectionDraft,
  checkTermsDraft,
  codTermsEditable,
  collectionOpen,
  freightTermsLabel,
  isFreightTerms,
  todayIst,
  type CollectionMode,
  type FreightTerms,
  REFERENCE_MAX,
} from '../../lib/codCollections'
import {
  listConsignmentCollections,
  recordCollection,
  setFreightTerms,
  type CollectionRow,
} from '../../services/agencyCollectionsApi'

/**
 * Freight terms and COD of one LR (#70). A record-only ledger: the staff note how the freight is paid and what the
 * consignee paid on delivery. Collapsed by default. Staff who manage the LR set the terms until pickup; staff who
 * handle money (dispatcher, fleet manager, finance) record a collection once the goods are delivered. The database
 * refuses every out-of-state or over-collection write, so the panel only shows what the server will accept.
 */

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900'
const INPUT = `mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 ${FOCUS_RING}`
const PRIMARY = `min-h-[44px] rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60 ${FOCUS_RING}`

export interface FreightTermsPanelProps {
  consignmentId: string
  grNumber: string
  status: string
  version: number
  freightTerms: string | null | undefined
  codAmountPaise: number | null | undefined
  /** dispatcher or fleet manager: set the freight terms and COD until pickup. */
  canManage: boolean
  /** dispatcher, fleet manager or finance: read the collections and record a receipt once delivered. */
  canRecord: boolean
  /** Called after the terms are saved so the page reloads the LR (and its version). */
  onSaved: () => void | Promise<void>
}

function newKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return `k-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export function FreightTermsPanel(props: FreightTermsPanelProps) {
  const { consignmentId, grNumber, status, version, freightTerms, codAmountPaise, canManage, canRecord } = props
  const cod = typeof codAmountPaise === 'number' ? codAmountPaise : 0
  const [open, setOpen] = useState(false)
  const idPrefix = useId()

  // Terms form
  const [terms, setTerms] = useState<FreightTerms>('paid')
  const [codText, setCodText] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<{ field?: 'terms' | 'cod'; text: string } | null>(null)
  const [saved, setSaved] = useState(false)

  // Collections
  const [collections, setCollections] = useState<CollectionRow[] | null>(null)
  const [collectionsError, setCollectionsError] = useState<string | null>(null)
  const [amount, setAmount] = useState('')
  const [mode, setMode] = useState<CollectionMode>('cash')
  const [date, setDate] = useState(() => todayIst())
  const [reference, setReference] = useState('')
  const [recording, setRecording] = useState(false)
  const [recordError, setRecordError] = useState<{ field?: string; text: string } | null>(null)
  const [recorded, setRecorded] = useState(false)
  const keyRef = useRef<string | null>(null)

  const editable = canManage && codTermsEditable(status)
  const collectable = collectionOpen(status)
  const collected = (collections ?? []).reduce((sum, c) => sum + c.amount_paise, 0)
  const remaining = Math.max(0, cod - collected)

  // Keep the form in step with the saved LR (the page reloads after each save).
  useEffect(() => {
    setTerms(isFreightTerms(freightTerms) ? freightTerms : 'paid')
    setCodText(cod > 0 ? (cod / 100).toFixed(2) : '')
  }, [freightTerms, cod])

  async function loadCollections(): Promise<void> {
    setCollectionsError(null)
    try {
      setCollections(await listConsignmentCollections(consignmentId))
    } catch (e) {
      setCollectionsError(e instanceof Error ? e.message : 'Failed to load the collections.')
    }
  }

  useEffect(() => {
    if (!open || !canRecord) return
    let cancelled = false
    listConsignmentCollections(consignmentId)
      .then((rows) => {
        if (!cancelled) setCollections(rows)
      })
      .catch((e: unknown) => {
        if (!cancelled) setCollectionsError(e instanceof Error ? e.message : 'Failed to load the collections.')
      })
    return () => {
      cancelled = true
    }
  }, [open, canRecord, consignmentId])

  const handleSaveTerms = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (saving) return
    setSaved(false)
    const check = checkTermsDraft({ terms, cod: codText })
    if (!check.ok) {
      setSaveError({ field: check.field, text: check.message })
      return
    }
    setSaving(true)
    setSaveError(null)
    try {
      const result = await setFreightTerms({
        consignmentId,
        terms: check.terms,
        codAmountPaise: check.codPaise,
        expectedVersion: version,
      })
      if (!result.ok) {
        setSaveError({ text: result.message })
        return
      }
      setSaved(true)
      await props.onSaved()
    } catch (e) {
      setSaveError({ text: e instanceof Error ? e.message : 'Failed to save the freight terms.' })
    } finally {
      setSaving(false)
    }
  }

  const handleRecord = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (recording) return
    setRecorded(false)
    const check = checkCollectionDraft({ amount, mode, date, reference, remainingPaise: remaining, today: todayIst() })
    if (!check.ok) {
      setRecordError({ field: check.field, text: check.message })
      return
    }
    setRecording(true)
    setRecordError(null)
    keyRef.current ??= newKey()
    try {
      const result = await recordCollection({
        consignmentId,
        amountPaise: check.amountPaise,
        mode: check.mode,
        collectedOn: check.date,
        reference: check.reference,
        idempotencyKey: keyRef.current,
      })
      if (!result.ok) {
        setRecordError({ text: result.message })
        return
      }
      keyRef.current = null
      setAmount('')
      setReference('')
      setRecorded(true)
      await loadCollections()
    } catch (e) {
      setRecordError({ text: e instanceof Error ? e.message : 'Failed to record the collection.' })
    } finally {
      setRecording(false)
    }
  }

  const termsId = `${idPrefix}-terms`
  const codId = `${idPrefix}-cod`
  const amountId = `${idPrefix}-amount`
  const modeName = `${idPrefix}-mode`
  const dateId = `${idPrefix}-date`
  const refId = `${idPrefix}-ref`
  const errorId = `${idPrefix}-error`
  const recordErrorId = `${idPrefix}-record-error`
  const summary = `${freightTermsLabel(freightTerms)} · COD ${cod > 0 ? formatPaise(cod) : 'none'}`

  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-900" data-testid={`freight-panel-${consignmentId}`}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={`${idPrefix}-body`}
        data-testid={`freight-toggle-${consignmentId}`}
        className={`flex min-h-[44px] w-full items-center justify-between gap-2 rounded-lg text-left text-sm font-semibold text-slate-900 dark:text-slate-100 ${FOCUS_RING}`}
      >
        <span className="flex flex-col">
          <span className="flex items-center gap-2">
            <Wallet size={16} aria-hidden="true" />
            Freight terms and COD
          </span>
          {!open && <span className="text-xs font-normal text-slate-600 dark:text-slate-400">{summary}</span>}
        </span>
        {open ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
      </button>

      {open && (
        <div id={`${idPrefix}-body`} className="space-y-4">
          <p className="text-sm text-slate-800 dark:text-slate-200">
            <span className="font-medium">Terms: </span>
            {freightTermsLabel(freightTerms)}
            <span className="mx-2 text-slate-400" aria-hidden="true">|</span>
            <span className="font-medium">COD: </span>
            {cod > 0 ? formatPaise(cod) : 'None to collect'}
          </p>

          {editable && (
            <form onSubmit={handleSaveTerms} className="space-y-3" aria-label={`Edit the freight terms of ${grNumber}`}>
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium text-slate-800 dark:text-slate-200">How the freight is paid</legend>
                <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                  {FREIGHT_TERMS.map((t) => (
                    <label key={t} htmlFor={`${termsId}-${t}`} className="flex min-h-[44px] items-center gap-2 text-sm text-slate-800 dark:text-slate-200">
                      <input
                        id={`${termsId}-${t}`}
                        type="radio"
                        name={termsId}
                        value={t}
                        checked={terms === t}
                        onChange={() => setTerms(t)}
                        className="h-4 w-4"
                      />
                      {FREIGHT_TERMS_LABEL[t]}
                    </label>
                  ))}
                </div>
              </fieldset>
              <div>
                <label htmlFor={codId} className="block text-sm font-medium text-slate-800 dark:text-slate-200">
                  COD amount to collect, in rupees (optional)
                </label>
                <input
                  id={codId}
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  value={codText}
                  onChange={(e) => setCodText(e.target.value)}
                  placeholder="e.g. 1500.00"
                  aria-invalid={saveError?.field === 'cod'}
                  aria-describedby={saveError ? errorId : undefined}
                  className={INPUT}
                />
              </div>
              {saveError && (
                <p id={errorId} role="alert" className="text-xs text-red-800 dark:text-red-300">{saveError.text}</p>
              )}
              {saved && !saveError && <p role="status" className="text-xs text-green-800 dark:text-green-300">Freight terms saved.</p>}
              <button type="submit" disabled={saving} className={`${PRIMARY} w-full sm:w-auto`}>
                {saving ? 'Saving…' : 'Save freight terms'}
              </button>
            </form>
          )}

          {canManage && !editable && (
            <p className="text-xs text-slate-600 dark:text-slate-400">The freight terms are fixed once the goods are on the way.</p>
          )}

          {canRecord && cod > 0 && (
            <section aria-label={`Collections for ${grNumber}`} className="space-y-3 border-t border-slate-200 pt-3 dark:border-slate-700">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Collected from the consignee</h3>
              {collectionsError && (
                <p role="alert" className="text-sm text-red-800 dark:text-red-300">{collectionsError}</p>
              )}
              {!collectionsError && collections === null && (
                <p role="status" className="text-sm text-slate-600 dark:text-slate-400">Loading the collections…</p>
              )}
              {collections !== null && (
                <>
                  <p className="text-sm text-slate-800 dark:text-slate-200">
                    Collected {formatPaise(collected)} of {formatPaise(cod)}
                    {remaining > 0 ? `, ${formatPaise(remaining)} still due` : ', fully collected'}.
                  </p>
                  {collections.length === 0 ? (
                    <p className="text-sm text-slate-600 dark:text-slate-400">No collection recorded yet.</p>
                  ) : (
                    <ul className="divide-y divide-slate-200 dark:divide-slate-700" aria-label="Recorded collections">
                      {collections.map((c) => (
                        <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm text-slate-800 dark:text-slate-200">
                          <span>
                            {c.collected_on} · {COLLECTION_MODE_LABEL[c.mode as CollectionMode] ?? c.mode}
                            {c.reference ? ` · ${c.reference}` : ''}
                          </span>
                          <span className="font-medium">{formatPaise(c.amount_paise)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}

              {!collectable && (
                <p className="text-xs text-slate-600 dark:text-slate-400">A collection can be recorded once the goods are delivered.</p>
              )}

              {collectable && remaining > 0 && (
                <form onSubmit={handleRecord} className="space-y-3" aria-label={`Record a collection for ${grNumber}`}>
                  <div>
                    <label htmlFor={amountId} className="block text-sm font-medium text-slate-800 dark:text-slate-200">Amount received, in rupees</label>
                    <input
                      id={amountId}
                      type="text"
                      inputMode="decimal"
                      autoComplete="off"
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      placeholder={`Up to ${(remaining / 100).toFixed(2)}`}
                      aria-invalid={recordError?.field === 'amount'}
                      aria-describedby={recordError ? recordErrorId : undefined}
                      className={INPUT}
                    />
                  </div>
                  <fieldset className="space-y-2">
                    <legend className="text-sm font-medium text-slate-800 dark:text-slate-200">How it was received</legend>
                    <div className="flex flex-col gap-2 sm:flex-row sm:gap-4">
                      {COLLECTION_MODES.map((m) => (
                        <label key={m} htmlFor={`${modeName}-${m}`} className="flex min-h-[44px] items-center gap-2 text-sm text-slate-800 dark:text-slate-200">
                          <input
                            id={`${modeName}-${m}`}
                            type="radio"
                            name={modeName}
                            value={m}
                            checked={mode === m}
                            onChange={() => setMode(m)}
                            className="h-4 w-4"
                          />
                          {COLLECTION_MODE_LABEL[m]}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                  <div>
                    <label htmlFor={dateId} className="block text-sm font-medium text-slate-800 dark:text-slate-200">Date received</label>
                    <input
                      id={dateId}
                      type="date"
                      value={date}
                      max={todayIst()}
                      onChange={(e) => setDate(e.target.value)}
                      aria-invalid={recordError?.field === 'date'}
                      aria-describedby={recordError ? recordErrorId : undefined}
                      className={INPUT}
                    />
                  </div>
                  <div>
                    <label htmlFor={refId} className="block text-sm font-medium text-slate-800 dark:text-slate-200">Reference (optional)</label>
                    <input
                      id={refId}
                      type="text"
                      value={reference}
                      maxLength={REFERENCE_MAX}
                      onChange={(e) => setReference(e.target.value)}
                      placeholder="UPI ID or receipt number"
                      aria-invalid={recordError?.field === 'reference'}
                      aria-describedby={recordError ? recordErrorId : undefined}
                      className={INPUT}
                    />
                  </div>
                  {recordError && (
                    <p id={recordErrorId} role="alert" className="text-xs text-red-800 dark:text-red-300">{recordError.text}</p>
                  )}
                  {recorded && !recordError && <p role="status" className="text-xs text-green-800 dark:text-green-300">Collection recorded.</p>}
                  <button type="submit" disabled={recording} className={`${PRIMARY} w-full sm:w-auto`}>
                    {recording ? 'Recording…' : 'Record collection'}
                  </button>
                </form>
              )}

              {collectable && remaining <= 0 && cod > 0 && (
                <p className="text-xs text-slate-600 dark:text-slate-400">The full COD is recorded for this LR.</p>
              )}
            </section>
          )}

          {!canRecord && cod > 0 && (
            <p className="text-sm text-slate-700 dark:text-slate-300">The collection details are not shown for your staff role.</p>
          )}
        </div>
      )}
    </div>
  )
}

export default FreightTermsPanel
