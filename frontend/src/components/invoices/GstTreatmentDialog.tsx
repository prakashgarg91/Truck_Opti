import { useEffect, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent } from 'react'
import { DEFAULT_GST_TREATMENT, DEFAULT_SAC_CODE, GST_TREATMENT_OPTIONS, type GstTreatment } from '../../lib/gstFreight'

// Issue #71: the one-time GST treatment acknowledgement. The server stores the choice with the user and the
// time; this dialog only collects it. A save that the server refuses keeps the dialog open with the reason.

export interface GstTreatmentCurrent {
  treatment: GstTreatment
  sacCode: string
  confirmed: boolean
}

interface GstTreatmentDialogProps {
  open: boolean
  current: GstTreatmentCurrent | null
  onClose: () => void
  /** Resolves to null on success, or to the message to show when the server refuses. */
  onSave: (treatment: GstTreatment, sacCode: string) => Promise<string | null>
  /**
   * False when the agency has no GSTIN (MONEY-3): it may not charge GST itself, so only reverse charge is offered.
   * Defaults to true.
   */
  agencyRegistered?: boolean
}

const FORWARD_TREATMENTS: ReadonlySet<GstTreatment> = new Set<GstTreatment>(['forward_5_no_itc', 'forward_18_itc'])

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900'
const SAC_PATTERN = /^[0-9]{4,8}$/

export default function GstTreatmentDialog({ open, current, onClose, onSave, agencyRegistered = true }: GstTreatmentDialogProps) {
  const options = agencyRegistered ? GST_TREATMENT_OPTIONS : GST_TREATMENT_OPTIONS.filter((o) => !FORWARD_TREATMENTS.has(o.value))
  const startTreatment = (t: GstTreatment | undefined): GstTreatment =>
    t && options.some((o) => o.value === t) ? t : DEFAULT_GST_TREATMENT
  const [treatment, setTreatment] = useState<GstTreatment>(startTreatment(current?.treatment))
  const [sacCode, setSacCode] = useState(current?.sacCode ?? DEFAULT_SAC_CODE)
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const firstRadio = useRef<HTMLInputElement | null>(null)

  // Each time the dialog opens, start from what the server holds (or the pre-selected default).
  useEffect(() => {
    if (!open) return
    setTreatment(startTreatment(current?.treatment))
    setSacCode(current?.sacCode ?? DEFAULT_SAC_CODE)
    setProblem(null)
    firstRadio.current?.focus()
    // Only on open: a refresh of `current` while the user is choosing must not reset their choice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  if (!open) return null

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    const sac = sacCode.trim()
    if (!SAC_PATTERN.test(sac)) {
      setProblem('The SAC code must be 4 to 8 digits.')
      return
    }
    setSaving(true)
    setProblem(null)
    try {
      const refusal = await onSave(treatment, sac)
      if (refusal) setProblem(refusal)
    } finally {
      setSaving(false)
    }
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && !saving) {
      event.stopPropagation()
      onClose()
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50 p-0 sm:items-center sm:p-4" onKeyDown={handleKeyDown}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="gst-treatment-title"
        aria-describedby="gst-treatment-intro"
        className="max-h-[92vh] w-full overflow-y-auto rounded-t-2xl bg-white p-4 shadow-xl sm:max-w-lg sm:rounded-2xl sm:p-6"
        data-testid="gst-treatment-dialog"
      >
        <h2 id="gst-treatment-title" className="text-lg font-bold text-slate-900">
          {current?.confirmed ? 'Change your GST treatment' : 'Confirm your GST treatment'}
        </h2>
        <p id="gst-treatment-intro" className="mt-1 text-sm text-slate-700">
          Choose how GST applies to your goods transport services (SAC {DEFAULT_SAC_CODE} is the default). You cannot issue an invoice until this is confirmed.
          Saving records your confirmation with your name and the time.
        </p>

        <form onSubmit={handleSubmit} noValidate className="mt-4 space-y-4">
          <fieldset className="space-y-2">
            <legend className="text-sm font-semibold text-slate-900">How GST applies to your freight</legend>
            {options.map((option, index) => {
              const checked = treatment === option.value
              return (
                <label
                  key={option.value}
                  className={`flex min-h-[44px] cursor-pointer gap-3 rounded-xl border p-3 ${checked ? 'border-indigo-500 bg-indigo-50' : 'border-slate-300'}`}
                >
                  <input
                    ref={index === 0 ? firstRadio : undefined}
                    type="radio"
                    name="gst-treatment"
                    value={option.value}
                    checked={checked}
                    disabled={saving}
                    onChange={() => setTreatment(option.value)}
                    aria-describedby={`gst-option-${option.value}`}
                    className={`mt-1 h-5 w-5 shrink-0 ${FOCUS_RING}`}
                  />
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-slate-900">{option.label}</span>
                    <span id={`gst-option-${option.value}`} className="mt-0.5 block text-xs text-slate-700">
                      {option.explanation}
                    </span>
                  </span>
                </label>
              )
            })}
            {!agencyRegistered && (
              <p className="text-xs text-slate-700" data-testid="gst-forward-needs-gstin">
                Charging GST yourself (forward charge) needs a GSTIN. Your agency profile has none, so only reverse charge is offered.
              </p>
            )}
          </fieldset>

          <div>
            <label htmlFor="gst-sac-code" className="block text-sm font-medium text-slate-800">
              SAC code
            </label>
            <input
              id="gst-sac-code"
              inputMode="numeric"
              maxLength={8}
              value={sacCode}
              onChange={(e) => setSacCode(e.target.value)}
              disabled={saving}
              aria-describedby="gst-sac-help"
              className={`mt-1 w-full min-h-[44px] rounded-xl border border-slate-300 px-3 ${FOCUS_RING}`}
            />
            <p id="gst-sac-help" className="mt-1 text-xs text-slate-700">
              9965 is the SAC for goods transport agency services. Change it only if your accountant tells you to.
            </p>
          </div>

          {problem && (
            <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">
              {problem}
            </p>
          )}

          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className={`min-h-[44px] rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-800 disabled:opacity-60 ${FOCUS_RING}`}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className={`min-h-[44px] rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white disabled:opacity-60 ${FOCUS_RING}`}
            >
              {saving ? 'Saving…' : current?.confirmed ? 'Save GST treatment' : 'Confirm GST treatment'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
