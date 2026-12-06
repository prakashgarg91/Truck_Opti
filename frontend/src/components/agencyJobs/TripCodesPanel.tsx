import { useState } from 'react'
import { KeyRound, CheckCircle2, RefreshCw } from 'lucide-react'
import { getTripCodes, type TripCodes } from '../../services/agencyTripCodesApi'
import { toUserFacingErrorMessage } from '../../utils/userFacingError'

const FOCUS_RING = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900'

type View =
  | { kind: 'closed' }
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'loaded'; codes: TripCodes }

/**
 * OPS-2: the driver's trip OTPs on an agency job card. On an agency's own load there is no customer to read
 * them out, so the dispatcher gives them to the driver: the pickup OTP at loading, the delivery OTP at the
 * drop. Loaded only when opened, so codes are not fetched for every card on the board.
 */
export default function TripCodesPanel({ jobId }: { jobId: string }) {
  const [view, setView] = useState<View>({ kind: 'closed' })
  const regionId = `trip-codes-${jobId}`
  const open = view.kind !== 'closed'

  const load = async () => {
    setView({ kind: 'loading' })
    try {
      setView({ kind: 'loaded', codes: await getTripCodes(jobId) })
    } catch (e) {
      setView({ kind: 'error', message: toUserFacingErrorMessage(e, 'Could not load the trip codes. Try again.') })
    }
  }

  return (
    <div className="mt-3">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={regionId}
        onClick={() => (open ? setView({ kind: 'closed' }) : load())}
        className={`w-full flex items-center justify-center gap-1.5 min-h-[44px] py-2 border border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300 rounded-xl text-xs font-semibold ${FOCUS_RING}`}
      >
        <KeyRound size={14} aria-hidden="true" />
        {open ? 'Hide driver trip OTPs' : 'Show driver trip OTPs'}
      </button>

      {open && (
        <div id={regionId} className="mt-2 p-3 rounded-xl bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800/40 text-xs space-y-2">
          {view.kind === 'loading' && <p role="status" className="text-slate-600 dark:text-slate-300">Loading trip codes...</p>}

          {view.kind === 'error' && (
            <div role="alert" className="flex items-center justify-between gap-2 text-red-700 dark:text-red-400">
              <span>{view.message}</span>
              <button
                type="button"
                onClick={load}
                className={`inline-flex items-center gap-1 min-h-[44px] px-3 rounded-xl border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 ${FOCUS_RING}`}
              >
                <RefreshCw size={12} aria-hidden="true" />
                Try again
              </button>
            </div>
          )}

          {view.kind === 'loaded' && view.codes.state === 'no_driver_offer' && (
            <p className="text-slate-700 dark:text-slate-300">The codes appear once a driver is assigned to this job.</p>
          )}

          {view.kind === 'loaded' && view.codes.state === 'customer_holds_codes' && (
            <p className="text-slate-700 dark:text-slate-300">The customer gives these codes to the driver from their tracking page.</p>
          )}

          {view.kind === 'loaded' && view.codes.state === 'ready' && (
            <>
              <div className="grid grid-cols-2 gap-2">
                <div data-testid="trip-code-pickup" className="rounded-lg bg-white dark:bg-slate-800 p-2">
                  <p className="font-semibold text-slate-700 dark:text-slate-200">Pickup OTP</p>
                  <p className="text-lg font-bold tracking-[0.3em] text-slate-900 dark:text-slate-50">{view.codes.pickupOtp}</p>
                  <p className="text-slate-600 dark:text-slate-400">
                    {view.codes.pickupVerified ? (
                      <span className="inline-flex items-center gap-1 text-green-700 dark:text-green-400">
                        <CheckCircle2 size={11} aria-hidden="true" /> Confirmed by the driver
                      </span>
                    ) : 'Give to the driver at loading'}
                  </p>
                </div>
                <div data-testid="trip-code-delivery" className="rounded-lg bg-white dark:bg-slate-800 p-2">
                  <p className="font-semibold text-slate-700 dark:text-slate-200">Delivery OTP</p>
                  <p className="text-lg font-bold tracking-[0.3em] text-slate-900 dark:text-slate-50">{view.codes.deliveryOtp}</p>
                  <p className="text-slate-600 dark:text-slate-400">Give to the driver once the goods are handed over</p>
                </div>
              </div>
              <p className="text-slate-600 dark:text-slate-400">
                These are the driver&apos;s trip OTPs for the driver app. They are not the receiver&apos;s LR delivery code
                from the tracking link, which is entered separately for the LR. Keep them private until each step.
              </p>
            </>
          )}
        </div>
      )}
    </div>
  )
}
