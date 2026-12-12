import { useEffect, useId, useState } from 'react'
import type { FormEvent } from 'react'
import { checkTermsDraft, describeTerms, type DetentionTerms } from '../../lib/detention'
import { getDetentionTerms, setDetentionTerms } from '../../services/agencyDetentionApi'

/**
 * A client's detention terms (#136): free hours at a stop, then a rate per hour or per day. Finance staff (and the
 * owner) edit them; everyone else sees them. The LR screen uses them to work out the detention on each trip.
 */

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2'
const INPUT = `mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 ${FOCUS_RING}`

export interface DetentionTermsEditorProps {
  agreementId: string
  clientName: string
  /** Finance scope (or the owner) and the agreement is not ended. */
  canEdit: boolean
}

export default function DetentionTermsEditor({ agreementId, clientName, canEdit }: DetentionTermsEditorProps) {
  const idPrefix = useId()
  const [terms, setTerms] = useState<DetentionTerms | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [freeHours, setFreeHours] = useState('')
  const [rate, setRate] = useState('')
  const [unit, setUnit] = useState('hour')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<{ field?: string; text: string } | null>(null)
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    let cancelled = false
    setLoaded(false)
    setLoadError(null)
    setSaved(false)
    setError(null)
    getDetentionTerms(agreementId)
      .then((t) => {
        if (cancelled) return
        setTerms(t)
        setFreeHours(t ? String(t.freeHours) : '')
        setRate(t ? (t.ratePaise / 100).toFixed(2) : '')
        setUnit(t ? t.unit : 'hour')
        setLoaded(true)
      })
      .catch((e: unknown) => {
        if (!cancelled) setLoadError(e instanceof Error ? e.message : 'Failed to load the detention terms.')
      })
    return () => {
      cancelled = true
    }
  }, [agreementId])

  const handleSave = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (saving) return
    setSaved(false)
    const check = checkTermsDraft({ freeHours, rate, unit })
    if (!check.ok) {
      setError({ field: check.field, text: check.message })
      return
    }
    const next = check.clear ? null : check.terms
    setSaving(true)
    setError(null)
    try {
      await setDetentionTerms(agreementId, next)
      setTerms(next)
      setSaved(true)
    } catch (e) {
      setError({ text: e instanceof Error ? e.message : 'Failed to save the detention terms.' })
    } finally {
      setSaving(false)
    }
  }

  const errorId = `${idPrefix}-error`
  const summary = terms ? describeTerms(terms) : 'No detention terms'

  return (
    <section className="space-y-2 rounded-xl border border-slate-200 p-3" data-testid="detention-terms-editor" aria-label={`Detention terms of ${clientName}`}>
      <h3 className="text-sm font-semibold text-slate-900">Detention (waiting at pickup or drop)</h3>
      {loadError && <p role="alert" className="text-sm text-red-800">{loadError}</p>}
      {!loaded && !loadError && <p className="text-sm text-slate-600">Loading…</p>}
      {loaded && (
        <>
          <p className="text-sm text-slate-800" data-testid="detention-terms-summary">{summary}</p>
          {canEdit && (
            <form onSubmit={handleSave} className="grid gap-2 sm:grid-cols-[1fr_1fr_1fr_auto] sm:items-end">
              <div>
                <label htmlFor={`${idPrefix}-free`} className="block text-xs font-medium text-slate-700">Free hours</label>
                <input
                  id={`${idPrefix}-free`}
                  type="text"
                  inputMode="decimal"
                  value={freeHours}
                  onChange={(e) => setFreeHours(e.target.value)}
                  placeholder="e.g. 4"
                  aria-invalid={error?.field === 'freeHours'}
                  aria-describedby={error ? errorId : undefined}
                  data-testid="detention-terms-free-hours"
                  className={INPUT}
                />
              </div>
              <div>
                <label htmlFor={`${idPrefix}-rate`} className="block text-xs font-medium text-slate-700">Rate in rupees</label>
                <input
                  id={`${idPrefix}-rate`}
                  type="text"
                  inputMode="decimal"
                  value={rate}
                  onChange={(e) => setRate(e.target.value)}
                  placeholder="e.g. 500"
                  aria-invalid={error?.field === 'rate'}
                  aria-describedby={error ? errorId : undefined}
                  data-testid="detention-terms-rate"
                  className={INPUT}
                />
              </div>
              <div>
                <label htmlFor={`${idPrefix}-unit`} className="block text-xs font-medium text-slate-700">Charged</label>
                <select
                  id={`${idPrefix}-unit`}
                  value={unit}
                  onChange={(e) => setUnit(e.target.value)}
                  data-testid="detention-terms-unit"
                  className={INPUT}
                >
                  <option value="hour">Per hour</option>
                  <option value="day">Per day</option>
                </select>
              </div>
              <button
                type="submit"
                disabled={saving}
                data-testid="detention-terms-save"
                className={`min-h-[44px] rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60 ${FOCUS_RING}`}
              >
                {saving ? 'Saving…' : 'Save terms'}
              </button>
              <p className="text-xs text-slate-600 sm:col-span-4">Leave free hours and rate blank to remove the terms.</p>
              {error && <p id={errorId} role="alert" className="text-xs text-red-800 sm:col-span-4">{error.text}</p>}
              {saved && !error && <p role="status" className="text-xs text-green-800 sm:col-span-4">Detention terms saved.</p>}
            </form>
          )}
        </>
      )}
    </section>
  )
}
