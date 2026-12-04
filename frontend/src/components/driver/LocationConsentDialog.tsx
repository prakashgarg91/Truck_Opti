import { useEffect, useId, useRef } from 'react'
import type { KeyboardEvent } from 'react'

// Asks the driver for opt-in location sharing for one trip (issue #53). Shown when the trip starts.
// Allow starts sharing for that job only; Not now starts the trip without sharing. Escape is the same as 'Not now'. Focus moves into the dialog and returns to the
// previously focused control when it closes.

const FOCUS_RING = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900'

interface LocationConsentDialogProps {
  onAllow: () => void
  onNotNow: () => void
  /** Optional line shown first, e.g. why the question is asked again for a reopened trip. */
  notice?: string
}

export default function LocationConsentDialog({ onAllow, onNotNow, notice }: LocationConsentDialogProps) {
  const headingId = useId()
  const bodyId = useId()
  const panelRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null
    panelRef.current?.focus()
    return () => {
      if (previouslyFocused && document.contains(previouslyFocused)) {
        previouslyFocused.focus()
      }
    }
  }, [])

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      onNotNow()
      return
    }
    if (event.key !== 'Tab') return
    // Keep Tab and Shift+Tab inside the dialog.
    const panel = panelRef.current
    const buttons = panel ? Array.from(panel.querySelectorAll<HTMLButtonElement>('button:not([disabled])')) : []
    if (buttons.length === 0) return
    const first = buttons[0]
    const last = buttons[buttons.length - 1]
    const active = document.activeElement
    if (event.shiftKey && (active === first || active === panel)) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && active === last) {
      event.preventDefault()
      first.focus()
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/60 p-4">
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        aria-describedby={bodyId}
        tabIndex={-1}
        onKeyDown={handleKeyDown}
        className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-800 p-5 shadow-xl focus:outline-none"
      >
        <h2 id={headingId} className="text-lg font-bold text-slate-800 dark:text-slate-100">
          Share your live location for this trip?
        </h2>
        <div id={bodyId} className="mt-3 space-y-3 text-sm text-slate-600 dark:text-slate-300">
          {notice && <p className="rounded-lg bg-amber-50 p-3 text-amber-900 dark:bg-amber-900/30 dark:text-amber-100">{notice}</p>}
          <p>
            <span className="font-semibold text-slate-700 dark:text-slate-200">What is shared:</span> your phone&apos;s
            position and speed, about once a minute.
          </p>
          <p>
            <span className="font-semibold text-slate-700 dark:text-slate-200">Who sees it:</span> your agency, and the
            customer who booked this shipment through its tracking link if it has one. TruckOpti platform
            administrators can view your position only with a logged support grant, and only for this trip.
          </p>
          <p>
            <span className="font-semibold text-slate-700 dark:text-slate-200">For how long:</span> only for this trip.
            Sharing stops when the trip ends or when you tap Stop.
          </p>
          <p>
            Tap <strong>Not now</strong> and the trip still starts, but nothing is shared.
          </p>
        </div>
        <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:justify-end">
          <button
            type="button"
            onClick={onAllow}
            className={`min-h-[44px] rounded-xl bg-blue-600 px-5 py-3 text-sm font-semibold text-white ${FOCUS_RING}`}
          >
            Allow
          </button>
          <button
            type="button"
            onClick={onNotNow}
            className={`min-h-[44px] rounded-xl border border-slate-200 bg-white px-5 py-3 text-sm font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 ${FOCUS_RING}`}
          >
            Not now
          </button>
        </div>
      </div>
    </div>
  )
}
