import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { CheckCircle2, Circle, RefreshCw, Truck, XCircle } from 'lucide-react'
import {
  publicShipmentTrackingApi,
  type PublicShipmentTracking,
  type ShipmentTrackingStatus,
  type ShipmentTrackingStep,
} from '../services/publicShipmentTrackingApi'
import { formatTrackingTime, usePrivateLinkMeta } from './PublicTrackingPage'
import { logger } from '../utils/logger'

// BOOK-12: public tracking page for a booked shipment, behind the link /s/<token>. No sign-in.
// Shows only what public_track_shipment returns: reference, route, pickup date, status and the trail.

const STEPS: { state: ShipmentTrackingStep; label: string }[] = [
  { state: 'booked', label: 'Booked' },
  { state: 'driver_assigned', label: 'Driver assigned' },
  { state: 'in_transit', label: 'Picked up, on the way' },
  { state: 'delivered', label: 'Delivered' },
]

function statusLabel(status: ShipmentTrackingStatus, driverAssigned: boolean): string {
  switch (status) {
    case 'pending':
      return driverAssigned ? 'Driver assigned, waiting for pickup' : 'Booked, finding a driver'
    case 'in_transit':
      return 'On the way'
    case 'delivered':
      return 'Delivered'
    case 'cancelled':
      return 'Cancelled'
  }
}

type ViewState =
  | { kind: 'loading' }
  | { kind: 'not_found' }
  | { kind: 'unavailable' }
  | { kind: 'ready'; tracking: PublicShipmentTracking }

export default function PublicShipmentTrackingPage() {
  const { token } = useParams<{ token: string }>()
  const [view, setView] = useState<ViewState>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)

  usePrivateLinkMeta()

  useEffect(() => {
    document.title = 'Track shipment | Truck Opti'
  }, [])

  useEffect(() => {
    let live = true
    setView({ kind: 'loading' })
    publicShipmentTrackingApi
      .track(token)
      .then((result) => {
        if (!live) return
        setView(result.ok ? { kind: 'ready', tracking: result.tracking } : { kind: result.error })
      })
      .catch((error: unknown) => {
        logger.error('[PublicShipmentTrackingPage] track failed:', error)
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
          <h1 className="text-xl font-semibold">Track shipment</h1>
        </header>

        {view.kind === 'loading' && (
          <div role="status" aria-busy="true" className="flex items-center gap-2 text-slate-700">
            <RefreshCw className="animate-spin" size={20} aria-hidden="true" />
            <span>Loading…</span>
          </div>
        )}

        {view.kind === 'not_found' && (
          <section data-testid="shipment-tracking-not-found" className="rounded-2xl border border-slate-200 bg-white p-4 space-y-2">
            <p className="font-medium text-slate-900">This tracking link is not valid.</p>
            <p className="text-sm text-slate-700">Check that the whole link was copied, or ask the person who sent it for a new one.</p>
          </section>
        )}

        {view.kind === 'unavailable' && (
          <section data-testid="shipment-tracking-unavailable" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 space-y-3">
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

        {view.kind === 'ready' && <ShipmentCard tracking={view.tracking} />}

        <p className="text-xs text-slate-500">
          Powered by <Link to="/" className="underline">Truck Opti</Link>
        </p>
      </div>
    </main>
  )
}

function ShipmentCard({ tracking }: { tracking: PublicShipmentTracking }) {
  const reached = new Map<ShipmentTrackingStep, string>()
  for (const e of tracking.events) if (!reached.has(e.status)) reached.set(e.status, e.at)
  const cancelled = tracking.status === 'cancelled'
  const cancelledAt = reached.get('cancelled')

  return (
    <section data-testid="shipment-tracking-card" className="rounded-2xl border border-slate-200 bg-white p-4 space-y-4">
      <div className="space-y-1">
        <p className="text-sm text-slate-600">Shipment</p>
        <p data-testid="shipment-tracking-reference" className="text-lg font-semibold text-slate-900 break-all">{tracking.reference}</p>
        <p data-testid="shipment-tracking-route" className="text-sm text-slate-700">{`${tracking.origin} to ${tracking.destination}`}</p>
        {tracking.pickupDate && <p className="text-sm text-slate-700">Pickup date: {tracking.pickupDate}</p>}
      </div>

      <p data-testid="shipment-tracking-status" className="rounded-xl bg-indigo-50 p-3 font-medium text-indigo-900">
        {statusLabel(tracking.status, tracking.driverAssigned)}
      </p>

      {cancelled ? (
        <p className="flex items-center gap-2 text-sm text-slate-700">
          <XCircle size={18} aria-hidden="true" className="shrink-0 text-slate-500" />
          {cancelledAt ? `This shipment was cancelled on ${formatTrackingTime(cancelledAt)}.` : 'This shipment was cancelled.'}
        </p>
      ) : (
        <ol aria-label="Progress" className="space-y-3">
          {STEPS.map((step) => {
            const at = reached.get(step.state)
            return (
              <li key={step.state} data-testid={`shipment-tracking-step-${step.state}`} data-done={at ? 'true' : 'false'} className="flex items-start gap-3">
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
      )}

      <p className="text-xs text-slate-500">Last updated {formatTrackingTime(tracking.updatedAt)}.</p>
    </section>
  )
}
