import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, FileText, Plus, Trash2 } from 'lucide-react'
import toast from 'react-hot-toast'
import { logger } from '../../utils/logger'
import { toUserFacingErrorMessage } from '../../utils/userFacingError'
import { agencyConsignmentsApi } from '../../services/agencyConsignmentsApi'
import { indiaCalendarDate } from '../../lib/indiaDate'
import type { ProofState } from '../../lib/grLr'
import {
  checkDrafts,
  draftFromInvoice,
  emptyDraft,
  EWAY_ON_ROAD_STATES,
  ewayExpiry,
  formatEwayBill,
  formatInvoiceDate,
  formatRupeesFromPaise,
  formatValidUntil,
  MAX_GOODS_INVOICES,
  missingEwayBill,
  rupeesToPaiseExact,
  summariseInvoices,
  worstEwayExpiry,
  type GoodsInvoice,
  type GoodsInvoiceDraft,
  type GoodsInvoiceField,
} from '../../lib/goodsInvoices'

// #70: the consignor's goods invoices on one consignment note (GR/LR), each with its value,
// package count and e-way bill number. The list is saved whole, against the revision it was
// read at; once the consignment is delivered it is locked. Truck Opti only records these
// numbers: nothing here talks to the e-way bill portal.

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900'

const LOCKED_STATES: ReadonlySet<ProofState> = new Set(['delivered', 'receipt_confirmed', 'disputed'])

const FIELD_KEY: Record<GoodsInvoiceField, keyof GoodsInvoiceDraft> = {
  invoice_number: 'invoiceNumber',
  invoice_date: 'invoiceDate',
  invoice_value: 'invoiceValue',
  eway_bill_number: 'ewayBillNumber',
  packages: 'packages',
  eway_valid_until: 'ewayValidUntil',
}

export interface GoodsInvoicesPanelProps {
  consignmentId: string
  grNumber: string
  status: ProofState
  /** Undefined while loading; null when the invoices could not be read. */
  revision: number | null | undefined
  invoices: GoodsInvoice[]
  /** Called after a save or a conflict, to reload the list. */
  onChanged: () => Promise<void> | void
}

function summaryText(invoices: GoodsInvoice[]): string {
  const s = summariseInvoices(invoices)
  const parts = [`${s.count} ${s.count === 1 ? 'invoice' : 'invoices'}`, formatRupeesFromPaise(s.totalPaise)]
  if (s.packages !== null) parts.push(`${s.packages.toLocaleString('en-IN')} ${s.packages === 1 ? 'package' : 'packages'}`)
  return parts.join(' · ')
}

export default function GoodsInvoicesPanel({ consignmentId, grNumber, status, revision, invoices, onChanged }: GoodsInvoicesPanelProps) {
  const [editing, setEditing] = useState(false)
  const [drafts, setDrafts] = useState<GoodsInvoiceDraft[]>([])
  const [saving, setSaving] = useState(false)
  const [opening, setOpening] = useState(false)
  // The revision the open editor was read at. Saves always use this, never the list's revision prop,
  // which can move on while the editor is open (another LR saved, the page reloaded).
  const [editRevision, setEditRevision] = useState<number | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [badField, setBadField] = useState<{ index: number; field: GoodsInvoiceField } | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const wasEditing = useRef(false)

  const locked = LOCKED_STATES.has(status)
  // #138: warn while the goods are on the road and an e-way bill has expired or expires within 12 hours.
  const onRoad = EWAY_ON_ROAD_STATES.has(status)
  const expiryWarning = onRoad ? worstEwayExpiry(invoices) : null
  const idFor = (index: number, key: keyof GoodsInvoiceDraft) => `goods-${consignmentId}-${index}-${key}`

  // Opening the editor moves focus to its first box; closing it returns focus to the button.
  useEffect(() => {
    if (editing && !wasEditing.current) document.getElementById(idFor(0, 'invoiceNumber'))?.focus()
    if (!editing && wasEditing.current) triggerRef.current?.focus()
    wasEditing.current = editing
    // idFor only depends on consignmentId
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing])

  useEffect(() => {
    if (badField) document.getElementById(idFor(badField.index - 1, FIELD_KEY[badField.field]))?.focus()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [badField])

  // The editor opens from a fresh read of this one LR (list and revision from one snapshot), never
  // from the page's list, which may be older or cut short.
  const startEditing = async () => {
    setMessage(null)
    setBadField(null)
    setOpening(true)
    try {
      const result = await agencyConsignmentsApi.readGoodsInvoices(consignmentId)
      if (!result.ok) {
        setMessage(result.message)
        return
      }
      if (LOCKED_STATES.has(result.status)) {
        setMessage('Invoices are locked once the consignment is delivered.')
        await onChanged()
        return
      }
      setDrafts(result.invoices.length > 0 ? result.invoices.map(draftFromInvoice) : [emptyDraft()])
      setEditRevision(result.revision)
      setEditing(true)
    } catch (e) {
      logger.error('[GoodsInvoicesPanel] open failed:', e)
      setMessage(toUserFacingErrorMessage(e, 'Failed to load invoices'))
    } finally {
      setOpening(false)
    }
  }

  const update = (index: number, key: keyof GoodsInvoiceDraft, value: string) => {
    setDrafts((rows) => rows.map((row, i) => (i === index ? { ...row, [key]: value } : row)))
  }

  const removeRow = (index: number) => {
    setDrafts((rows) => rows.filter((_, i) => i !== index))
    setBadField(null)
  }

  const handleSave = async () => {
    if (editRevision === null) return
    setMessage(null)
    setBadField(null)
    const today = indiaCalendarDate(new Date()) ?? '9999-12-31'
    const checked = checkDrafts(drafts, today)
    if (!checked.ok) {
      setMessage(checked.message)
      if (checked.field) setBadField({ index: checked.index, field: checked.field })
      return
    }
    setSaving(true)
    try {
      const result = await agencyConsignmentsApi.setGoodsInvoices({ consignmentId, invoices: checked.invoices, expectedRevision: editRevision })
      if (result.ok) {
        toast.success(result.invoices.length === 0 ? 'Invoices removed' : 'Invoices saved')
        setEditing(false)
        await onChanged()
        return
      }
      setMessage(result.error === 'version_conflict' ? 'Someone else changed these invoices. The latest list is shown; make your change again.' : result.message)
      if (result.error === 'version_conflict' || result.error === 'invoices_locked') {
        setEditing(false)
        await onChanged()
      }
    } catch (e) {
      logger.error('[GoodsInvoicesPanel] save failed:', e)
      setMessage(toUserFacingErrorMessage(e, 'Failed to save the invoices'))
    } finally {
      setSaving(false)
    }
  }

  const headingId = `goods-heading-${consignmentId}`

  return (
    <section aria-labelledby={headingId} data-testid={`goods-invoices-${consignmentId}`} className="space-y-2 rounded-xl border border-slate-200 p-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <h3 id={headingId} className="flex items-center gap-1 text-sm font-semibold text-slate-900">
          <FileText size={16} aria-hidden="true" /> Goods invoices and e-way bills
        </h3>
        {!editing && typeof revision === 'number' && !locked && (
          <button
            ref={triggerRef}
            type="button"
            onClick={startEditing}
            disabled={opening}
            aria-label={`${invoices.length > 0 ? 'Edit' : 'Add'} invoices for ${grNumber}`}
            className={`min-h-[44px] rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-800 disabled:opacity-60 ${FOCUS_RING}`}
          >
            {opening ? 'Loading…' : invoices.length > 0 ? 'Edit invoices' : 'Add invoices'}
          </button>
        )}
      </div>

      {revision === undefined && <p className="text-sm text-slate-600">Loading invoices…</p>}
      {revision === null && (
        <p className="text-sm text-amber-900">Invoices could not be loaded. Reload the page to try again.</p>
      )}

      {message && (
        <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{message}</p>
      )}

      {!editing && typeof revision === 'number' && (
        <>
          {invoices.length === 0 ? (
            <p className="text-sm text-slate-700">
              {locked ? 'No invoices were recorded on this LR.' : 'No invoices on this LR yet.'}
            </p>
          ) : (
            <>
              <p className="text-sm font-medium text-slate-900" data-testid={`goods-summary-${consignmentId}`}>{summaryText(invoices)}</p>
              {expiryWarning && (
                <p
                  role="alert"
                  data-testid={`eway-expiry-warning-${consignmentId}`}
                  className={`flex items-start gap-2 rounded-xl border p-3 text-sm ${
                    expiryWarning.level === 'expired' ? 'border-red-200 bg-red-50 text-red-800' : 'border-amber-200 bg-amber-50 text-amber-900'
                  }`}
                >
                  <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                  <span>
                    {expiryWarning.level === 'expired'
                      ? `E-way bill ${formatEwayBill(expiryWarning.invoice.ewayBillNumber ?? '')} expired on ${formatValidUntil(expiryWarning.invoice.ewayValidUntil ?? '')} while the goods are on the road. Extend it on the e-way bill portal now to avoid a penalty.`
                      : `E-way bill ${formatEwayBill(expiryWarning.invoice.ewayBillNumber ?? '')} expires on ${formatValidUntil(expiryWarning.invoice.ewayValidUntil ?? '')}. Extend it on the e-way bill portal if the truck will not reach in time.`}
                  </span>
                </p>
              )}
              {onRoad && invoices.some((inv) => inv.ewayBillNumber) && (
                <p className="text-xs text-slate-600" data-testid={`eway-part-b-hint-${consignmentId}`}>
                  If the truck changes on the way, update Part B of the e-way bill with the new vehicle number before it moves.
                </p>
              )}
              <ul className="divide-y divide-slate-100" aria-label={`Invoices on ${grNumber}`}>
                {invoices.map((inv) => (
                  <li key={inv.invoiceNumber} className="py-2 text-sm">
                    <p className="break-words text-slate-900">
                      <span className="font-medium">{inv.invoiceNumber}</span>
                      {inv.invoiceDate && <span className="text-slate-600"> · {formatInvoiceDate(inv.invoiceDate)}</span>}
                      <span className="text-slate-800"> · {formatRupeesFromPaise(rupeesToPaiseExact(inv.invoiceValue))}</span>
                      {inv.packages !== null && (
                        <span className="text-slate-600"> · {inv.packages} {inv.packages === 1 ? 'package' : 'packages'}</span>
                      )}
                    </p>
                    {inv.ewayBillNumber ? (
                      <p className="text-xs text-slate-700">
                        E-way bill {formatEwayBill(inv.ewayBillNumber)}
                        {inv.ewayValidUntil && (
                          <span
                            data-testid={`eway-valid-until-${inv.ewayBillNumber}`}
                            className={
                              onRoad && ewayExpiry(inv.ewayValidUntil) === 'expired'
                                ? 'font-semibold text-red-800'
                                : onRoad && ewayExpiry(inv.ewayValidUntil) === 'soon'
                                  ? 'font-semibold text-amber-900'
                                  : ''
                            }
                          >
                            {' '}· {onRoad && ewayExpiry(inv.ewayValidUntil) === 'expired' ? 'expired' : 'valid until'} {formatValidUntil(inv.ewayValidUntil)}
                          </span>
                        )}
                      </p>
                    ) : missingEwayBill(inv) ? (
                      <p className="flex items-center gap-1 text-xs text-amber-900">
                        <AlertTriangle size={14} aria-hidden="true" />
                        No e-way bill. Goods worth more than ₹50,000 usually need one.
                      </p>
                    ) : (
                      <p className="text-xs text-slate-600">No e-way bill</p>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          {locked && <p className="text-xs text-slate-600">Invoices are locked once the consignment is delivered.</p>}
        </>
      )}

      {editing && (
        <div className="space-y-3">
          <p className="text-xs text-slate-600">
            Truck Opti records these numbers on the LR. It does not check them with the e-way bill portal.
          </p>
          {drafts.length === 0 && <p className="text-sm text-slate-700">No invoices. Saving will clear the list.</p>}
          {drafts.map((d, i) => (
            <fieldset key={i} className="space-y-2 rounded-xl border border-slate-200 p-3">
              <legend className="px-1 text-sm font-semibold text-slate-900">Invoice {i + 1}</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                <div>
                  <label htmlFor={idFor(i, 'invoiceNumber')} className="block text-xs font-medium text-slate-700">Invoice number</label>
                  <input
                    id={idFor(i, 'invoiceNumber')}
                    value={d.invoiceNumber}
                    maxLength={40}
                    autoComplete="off"
                    aria-invalid={badField?.index === i + 1 && badField.field === 'invoice_number'}
                    onChange={(e) => update(i, 'invoiceNumber', e.target.value)}
                    className={`mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 ${FOCUS_RING}`}
                  />
                </div>
                <div>
                  <label htmlFor={idFor(i, 'invoiceDate')} className="block text-xs font-medium text-slate-700">
                    Invoice date <span className="font-normal">(optional)</span>
                  </label>
                  <input
                    id={idFor(i, 'invoiceDate')}
                    type="date"
                    value={d.invoiceDate}
                    aria-invalid={badField?.index === i + 1 && badField.field === 'invoice_date'}
                    onChange={(e) => update(i, 'invoiceDate', e.target.value)}
                    className={`mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 ${FOCUS_RING}`}
                  />
                </div>
                <div>
                  <label htmlFor={idFor(i, 'invoiceValue')} className="block text-xs font-medium text-slate-700">Goods value (₹)</label>
                  <input
                    id={idFor(i, 'invoiceValue')}
                    inputMode="decimal"
                    value={d.invoiceValue}
                    autoComplete="off"
                    aria-invalid={badField?.index === i + 1 && badField.field === 'invoice_value'}
                    onChange={(e) => update(i, 'invoiceValue', e.target.value)}
                    className={`mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 ${FOCUS_RING}`}
                  />
                </div>
                <div>
                  <label htmlFor={idFor(i, 'packages')} className="block text-xs font-medium text-slate-700">
                    Packages <span className="font-normal">(optional)</span>
                  </label>
                  <input
                    id={idFor(i, 'packages')}
                    inputMode="numeric"
                    value={d.packages}
                    autoComplete="off"
                    aria-invalid={badField?.index === i + 1 && badField.field === 'packages'}
                    onChange={(e) => update(i, 'packages', e.target.value)}
                    className={`mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 ${FOCUS_RING}`}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor={idFor(i, 'ewayBillNumber')} className="block text-xs font-medium text-slate-700">
                    E-way bill number <span className="font-normal">(12 digits, optional)</span>
                  </label>
                  <input
                    id={idFor(i, 'ewayBillNumber')}
                    inputMode="numeric"
                    value={d.ewayBillNumber}
                    autoComplete="off"
                    aria-invalid={badField?.index === i + 1 && badField.field === 'eway_bill_number'}
                    onChange={(e) => update(i, 'ewayBillNumber', e.target.value)}
                    className={`mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 ${FOCUS_RING}`}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor={idFor(i, 'ewayValidUntil')} className="block text-xs font-medium text-slate-700">
                    E-way bill valid until <span className="font-normal">(India time, optional, from the printed e-way bill)</span>
                  </label>
                  <input
                    id={idFor(i, 'ewayValidUntil')}
                    type="datetime-local"
                    value={d.ewayValidUntil}
                    aria-invalid={badField?.index === i + 1 && badField.field === 'eway_valid_until'}
                    onChange={(e) => update(i, 'ewayValidUntil', e.target.value)}
                    className={`mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 ${FOCUS_RING}`}
                  />
                </div>
              </div>
              <button
                type="button"
                onClick={() => removeRow(i)}
                disabled={saving}
                aria-label={`Remove invoice ${i + 1}`}
                className={`flex min-h-[44px] items-center justify-center gap-1 rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-800 disabled:opacity-60 ${FOCUS_RING}`}
              >
                <Trash2 size={16} aria-hidden="true" /> Remove
              </button>
            </fieldset>
          ))}
          <div className="flex flex-col gap-2 sm:flex-row">
            <button
              type="button"
              onClick={() => setDrafts((rows) => [...rows, emptyDraft()])}
              disabled={saving || drafts.length >= MAX_GOODS_INVOICES}
              className={`flex min-h-[44px] items-center justify-center gap-1 rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-800 disabled:opacity-60 ${FOCUS_RING}`}
            >
              <Plus size={16} aria-hidden="true" /> Add invoice
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className={`min-h-[44px] rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white disabled:opacity-60 ${FOCUS_RING}`}
            >
              {saving ? 'Saving…' : 'Save invoices'}
            </button>
            <button
              type="button"
              onClick={() => {
                setEditing(false)
                setMessage(null)
                setBadField(null)
              }}
              disabled={saving}
              className={`min-h-[44px] rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-800 disabled:opacity-60 ${FOCUS_RING}`}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
