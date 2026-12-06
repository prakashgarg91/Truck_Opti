import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { AlertTriangle, CheckCircle2, Circle, RefreshCw, Truck } from 'lucide-react'
import type { ProofState } from '../lib/grLr'
import { publicTrackingApi, type PublicTracking } from '../services/publicTrackingApi'
import { logger } from '../utils/logger'

// #70 item 1: public tracking page behind the link /t/<token>. No sign-in. Shows only what
// public_track_consignment returns: GR number, status, the transporter's name and the trail.

const STEPS: { state: ProofState; label: string }[] = [
  { state: 'created', label: 'Booked' },
  { state: 'picked_up', label: 'Picked up' },
  { state: 'in_transit', label: 'In transit' },
  { state: 'delivered', label: 'Delivered' },
  { state: 'receipt_confirmed', label: 'Receipt confirmed' },
]

const STATUS_LABEL: Record<ProofState, string> = {
  created: 'Booked, waiting for pickup',
  picked_up: 'Picked up',
  in_transit: 'In transit',
  delivered: 'Delivered',
  receipt_confirmed: 'Delivered and receipt confirmed',
  disputed: 'Issue reported',
}

const TIME_FORMAT = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})

export function formatTrackingTime(iso: string): string {
  return `${TIME_FORMAT.format(new Date(iso))} IST`
}

/** Keeps the link out of search engines and out of the Referer header while the page is open. */
export function usePrivateLinkMeta() {
  useEffect(() => {
    const added: HTMLMetaElement[] = []
    for (const [name, content] of [
      ['robots', 'noindex, nofollow'],
      ['referrer', 'no-referrer'],
    ]) {
      const meta = document.createElement('meta')
      meta.name = name
      meta.content = content
      meta.dataset.publicTracking = 'true'
      document.head.appendChild(meta)
      added.push(meta)
    }
    return () => added.forEach((m) => m.remove())
  }, [])
}

type ViewState =
  | { kind: 'loading' }
  | { kind: 'not_found' }
  | { kind: 'unavailable' }
  | { kind: 'ready'; tracking: PublicTracking }

export default function PublicTrackingPage() {
  const { token } = useParams<{ token: string }>()
  const [view, setView] = useState<ViewState>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)

  usePrivateLinkMeta()

  useEffect(() => {
    document.title = 'Track consignment | Truck Opti'
  }, [])

  useEffect(() => {
    let live = true
    setView({ kind: 'loading' })
    publicTrackingApi
      .track(token)
      .then((result) => {
        if (!live) return
        setView(result.ok ? { kind: 'ready', tracking: result.tracking } : { kind: result.error })
      })
      .catch((error: unknown) => {
        logger.error('[PublicTrackingPage] track failed:', error)
        if (live) setView({ kind: 'unavailable' })
      })
    return () => {
      live = false
    }
  }, [token, attempt])

  return (
    <main className="min-h-screen bg-slate-50 p-4 md:p-8">
      <div className="mx-auto max-w-xl space-y-4">
        <header className="flex items-center gap-2 text-slate-900">
          <Truck size={24} aria-hidden="true" className="text-indigo-600" />
          <h1 className="text-xl font-semibold">Track consignment</h1>
        </header>

        {view.kind === 'loading' && (
          <div role="status" aria-busy="true" data-testid="public-tracking-loading" className="flex items-center gap-2 text-slate-700">
            <RefreshCw className="animate-spin" size={20} aria-hidden="true" />
            <span>Loading…</span>
          </div>
        )}

        {view.kind === 'not_found' && (
          <section data-testid="public-tracking-not-found" className="rounded-2xl border border-slate-200 bg-white p-4 space-y-2">
            <p className="font-medium text-slate-900">This tracking link is not valid.</p>
            <p className="text-sm text-slate-700">
              Check that the whole link was copied, or ask the transporter who sent it for a new one.
            </p>
          </section>
        )}

        {view.kind === 'unavailable' && (
          <section data-testid="public-tracking-unavailable" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 space-y-3">
            <p className="text-sm text-amber-900">Tracking could not be loaded just now.</p>
            <button
              type="button"
              onClick={() => setAttempt((n) => n + 1)}
              className="min-h-[44px] rounded-xl border border-amber-300 bg-white px-4 text-sm font-semibold text-amber-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              Try again
            </button>
          </section>
        )}

        {view.kind === 'ready' && <TrackingCard tracking={view.tracking} />}

        <p className="text-xs text-slate-500">
          Powered by <Link to="/" className="underline">Truck Opti</Link>
        </p>
      </div>
    </main>
  )
}

function TrackingCard({ tracking }: { tracking: PublicTracking }) {
  const reached = new Map<ProofState, string>()
  for (const e of tracking.events) if (!reached.has(e.status)) reached.set(e.status, e.at)
  const disputed = tracking.status === 'disputed'

  return (
    <section data-testid="public-tracking-card" className="rounded-2xl border border-slate-200 bg-white p-4 space-y-4">
      <div className="space-y-1">
        <p className="text-sm text-slate-600">Consignment note</p>
        <p data-testid="public-tracking-gr" className="text-lg font-semibold text-slate-900 break-all">{tracking.grNumber}</p>
        <p className="text-sm text-slate-700">Transporter: <span data-testid="public-tracking-agency">{tracking.agencyName}</span></p>
      </div>

      <p data-testid="public-tracking-status" className="rounded-xl bg-indigo-50 p-3 font-medium text-indigo-900">
        {STATUS_LABEL[tracking.status]}
      </p>

      {tracking.deliveryCode && (
        <div data-testid="public-tracking-delivery-code" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 space-y-1">
          <p className="text-sm font-medium text-emerald-900">LR delivery code</p>
          <p className="text-2xl font-semibold tracking-[0.3em] text-emerald-950">{tracking.deliveryCode}</p>
          <p className="text-sm text-emerald-900">
            Give this code to the driver only after you have received and checked your goods. It confirms the delivery to the transporter.
          </p>
        </div>
      )}

      {disputed && (
        <p role="alert" className="flex gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          <AlertTriangle size={18} aria-hidden="true" className="shrink-0" />
          An issue has been reported on this consignment. The transporter is looking into it.
        </p>
      )}

      <ol aria-label="Progress" className="space-y-3">
        {STEPS.map((step) => {
          const at = reached.get(step.state)
          return (
            <li key={step.state} data-testid={`public-tracking-step-${step.state}`} data-done={at ? 'true' : 'false'} className="flex items-start gap-3">
              {at ? (
                <CheckCircle2 size={20} aria-hidden="true" className="mt-0.5 shrink-0 text-emerald-600" />
              ) : (
                <Circle size={20} aria-hidden="true" className="mt-0.5 shrink-0 text-slate-300" />
              )}
              <div>
                <p className={at ? 'font-medium text-slate-900' : 'text-slate-500'}>
                  {step.label}
                  <span className="sr-only">{at ? ', done' : ', not yet'}</span>
                </p>
                {at && <p className="text-sm text-slate-600">{formatTrackingTime(at)}</p>}
              </div>
            </li>
          )
        })}
      </ol>

      <p className="text-xs text-slate-500">Last updated {formatTrackingTime(tracking.updatedAt)}. For questions about this delivery, contact the transporter.</p>
    </section>
  )
}
