import { useCallback, useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { AlertCircle, Fuel, RefreshCw, ShieldAlert } from 'lucide-react'
import toast from 'react-hot-toast'
import { logger } from '../utils/logger'
import { toUserFacingErrorMessage } from '../utils/userFacingError'
import { agencyFleetCareApi, type FuelLogRow, type Refusal, type TruckRow } from '../services/agencyFleetCareApi'
import { subscriptionInfoFromError } from '../lib/subscriptionGuard'
import type { SubscriptionErrorInfo } from '../lib/billingState'
import { SubscriptionLimitPrompt } from '../components/billing/BillingGate'
import {
  autoFuelTotal,
  PAYMENT_MODES,
  formatRupees,
  parseFuelForm,
  truckFuelStats,
  type FieldErrors,
  type FuelFormInput,
} from '../lib/fleetCare'

// TO-150 fuel logs. Lists every fill (odometer order), shows km per litre and cost per km for each
// truck, and records new fills through agency_fuel_log_record. Fleet managers and finance write;
// every other staff scope reads. The database re-validates everything; the checks here give faster
// feedback. Fuel logs are never deleted: a wrong entry is corrected by recording the right one.

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900'
const INPUT = `mt-1 w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm text-slate-900 disabled:opacity-60 ${FOCUS_RING}`
const PRIMARY_BUTTON = `min-h-[44px] rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white disabled:opacity-60 ${FOCUS_RING}`
const CARD = 'rounded-2xl border border-slate-200 bg-white p-4 space-y-3'

const DENIAL_MESSAGES = new Set(['Agency approval is required.', 'Your access scope does not allow this action.', 'Sign-in is required.'])
// Shown for any read failure that is not a real refusal, so a network or server error never reads as a role problem.
const LOAD_FAILED = 'Could not load fuel logs. Check your connection and try again.'

const PAYMENT_LABEL: Record<(typeof PAYMENT_MODES)[number], string> = {
  cash: 'Cash',
  card: 'Card',
  upi: 'UPI',
  fleet_card: 'Fleet card',
  bank_transfer: 'Bank transfer',
  credit: 'Credit',
  other: 'Other',
}

const EMPTY_FORM: FuelFormInput = {
  truckId: '',
  filledOn: '',
  litres: '',
  pricePerLitre: '',
  totalAmount: '',
  odometerKm: '',
  station: '',
  paymentMode: '',
  receiptRef: '',
}

/** Today's calendar day in India, as YYYY-MM-DD. */
function todayIso(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
}

function newKey(): string {
  return globalThis.crypto.randomUUID()
}

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null
  return (
    <p id={id} className="mt-1 flex items-center gap-1 text-xs text-red-700">
      <AlertCircle size={12} aria-hidden="true" />
      {message}
    </p>
  )
}

export default function AgencyFuelPage() {
  useEffect(() => {
    document.title = 'Fuel logs - TruckOpti'
  }, [])

  const today = useMemo(() => todayIso(), [])
  const [trucks, setTrucks] = useState<TruckRow[]>([])
  const [logs, setLogs] = useState<FuelLogRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [denied, setDenied] = useState(false)

  // #132: the date starts at today; the total follows litres x rate until typed by hand.
  const [form, setForm] = useState<FuelFormInput>(() => ({ ...EMPTY_FORM, filledOn: today }))
  const [totalTyped, setTotalTyped] = useState(false)
  const [errors, setErrors] = useState<FieldErrors<keyof FuelFormInput>>({})
  const [refusalMessage, setRefusalMessage] = useState<string | null>(null)
  const [idemKey, setIdemKey] = useState(newKey)
  const [submitting, setSubmitting] = useState(false)
  const [limitInfo, setLimitInfo] = useState<SubscriptionErrorInfo | null>(null)

  const load = useCallback(async () => {
    try {
      setError(null)
      const [t, l] = await Promise.all([agencyFleetCareApi.listTrucks(), agencyFleetCareApi.listFuelLogs()])
      setTrucks(t)
      setLogs(l)
      setDenied(false)
    } catch (err) {
      logger.error('[AgencyFuelPage] load failed:', err)
      const message = toUserFacingErrorMessage(err, LOAD_FAILED)
      if (DENIAL_MESSAGES.has(message)) setDenied(true)
      else setError(LOAD_FAILED)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const truckLabel = useCallback(
    (id: string) => {
      const t = trucks.find((x) => x.id === id)
      return t ? `${t.rc_number} · ${t.vehicle_type}` : 'Unknown truck'
    },
    [trucks]
  )

  const stats = useMemo(() => truckFuelStats(logs.map((l) => ({ truckId: l.truck_id, filledOn: l.filled_on, odometerKm: l.odometer_km, litres: l.litres, totalAmount: l.total_amount }))), [logs])
  const recent = useMemo(() => [...logs].sort((a, b) => b.filled_on.localeCompare(a.filled_on) || b.odometer_km - a.odometer_km), [logs])

  const setField = (field: keyof FuelFormInput, value: string) => {
    const followsRate = !totalTyped && (field === 'litres' || field === 'pricePerLitre')
    if (field === 'totalAmount') setTotalTyped(value.trim() !== '')
    setForm((prev) => {
      const next = { ...prev, [field]: value }
      if (followsRate) next.totalAmount = autoFuelTotal(next.litres, next.pricePerLitre)
      return next
    })
    setErrors((prev) => ({ ...prev, [field]: undefined, ...(followsRate ? { totalAmount: undefined } : {}) }))
    setRefusalMessage(null)
  }

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setLimitInfo(null)
    const parsed = parseFuelForm(form, today)
    if (!parsed.ok) {
      setErrors(parsed.errors)
      const firstField = (Object.keys(parsed.errors) as (keyof FuelFormInput)[])[0]
      document.getElementById(`fuel-${firstField}`)?.focus()
      return
    }
    setErrors({})
    setSubmitting(true)
    try {
      const result = await agencyFleetCareApi.recordFuelLog({ ...parsed.value, idempotencyKey: idemKey })
      if (result.ok) {
        toast.success(result.replay ? 'That fuel log was already saved.' : 'Fuel log saved.')
        // Keep the truck: a fleet usually logs several fills for one vehicle in a row. Other fields reset.
        setForm({ ...EMPTY_FORM, filledOn: today, truckId: form.truckId })
        setTotalTyped(false)
        setIdemKey(newKey())
        await load()
      } else {
        const refused = result as Refusal
        setRefusalMessage(refused.message)
        toast.error(refused.message)
      }
    } catch (err) {
      logger.error('[AgencyFuelPage] save failed:', err)
      const limit = subscriptionInfoFromError(err)
      if (limit) setLimitInfo(limit)
      else setRefusalMessage(toUserFacingErrorMessage(err, 'Failed to save fuel log'))
    } finally {
      setSubmitting(false)
    }
  }

  if (loading) {
    return (
      <div role="status" aria-busy="true" className="min-h-screen flex items-center justify-center" data-testid="fuel-loading">
        <RefreshCw className="animate-spin text-indigo-600" size={32} aria-hidden="true" />
        <span className="sr-only">Loading fuel logs…</span>
      </div>
    )
  }

  if (denied) {
    return (
      <div className="p-4 md:p-8 max-w-2xl mx-auto" data-testid="fuel-denied">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-center">
          <ShieldAlert className="mx-auto text-amber-700" size={32} aria-hidden="true" />
          <h1 className="mt-3 text-lg font-bold text-slate-900">You do not have access to fuel logs</h1>
          <p className="mt-1 text-sm text-slate-700">Ask the agency owner for staff access.</p>
        </div>
      </div>
    )
  }

  return (
    <div className="p-4 md:p-8 space-y-6 max-w-2xl md:max-w-5xl mx-auto">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-bold text-slate-900 dark:text-slate-100">
          <Fuel size={22} aria-hidden="true" /> Fuel logs
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          Record every fill to see km per litre and fuel cost per km for each truck. Logs cannot be deleted; record a correction instead.
        </p>
      </div>

      {limitInfo && <SubscriptionLimitPrompt info={limitInfo} onDismiss={() => setLimitInfo(null)} />}

      {error && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <span>{error}</span>
          <button type="button" onClick={() => { setLoading(true); load() }} className={`min-h-[44px] rounded-xl border border-red-300 px-4 font-semibold ${FOCUS_RING}`}>
            Try again
          </button>
        </div>
      )}

      <section aria-labelledby="mileage-heading" className={CARD}>
        <h2 id="mileage-heading" className="text-base font-bold text-slate-900">Mileage by truck</h2>
        {stats.length === 0 ? (
          <p data-testid="fuel-mileage-empty" className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
            Mileage appears after a truck has two fills.
          </p>
        ) : (
          <>
            {/* #133: phones get one card per truck; the table shows from md up. */}
            <ul aria-label="Mileage by truck" data-testid="fuel-mileage-cards" className="space-y-2 md:hidden">
              {stats.map((s) => (
                <li key={s.truckId} className="rounded-xl border border-slate-200 p-3 text-sm">
                  <p className="font-semibold text-slate-900">{truckLabel(s.truckId)}</p>
                  <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-slate-700">
                    <dt className="text-slate-500">Km per litre</dt>
                    <dd className="text-right font-medium">{s.kmPerLitre === null ? 'Not enough data' : s.kmPerLitre.toFixed(2)}</dd>
                    <dt className="text-slate-500">Fuel cost per km</dt>
                    <dd className="text-right font-medium">{s.costPerKm === null ? 'Not enough data' : formatRupees(s.costPerKm)}</dd>
                    <dt className="text-slate-500">Fills</dt>
                    <dd className="text-right">{s.fills}</dd>
                    {s.excludedSegments > 0 && (
                      <>
                        <dt className="text-slate-500">Excluded segments</dt>
                        <dd className="text-right">{s.excludedSegments}</dd>
                      </>
                    )}
                  </dl>
                </li>
              ))}
            </ul>
            <div className="hidden md:block">
              <div role="region" tabIndex={0} aria-label="Mileage by truck table" className="overflow-x-auto">
                <table className="min-w-full text-left text-sm">
                  <caption className="sr-only">Km per litre and fuel cost per km for each truck</caption>
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-600">
                      <th scope="col" className="py-2 pr-4 font-semibold">Truck</th>
                      <th scope="col" className="py-2 pr-4 font-semibold">Fills</th>
                      <th scope="col" className="py-2 pr-4 font-semibold">Km per litre</th>
                      <th scope="col" className="py-2 pr-4 font-semibold">Fuel cost per km</th>
                      <th scope="col" className="py-2 font-semibold">Excluded segments</th>
                    </tr>
                  </thead>
                  <tbody>
                    {stats.map((s) => (
                      <tr key={s.truckId} className="border-b border-slate-100">
                        <td className="py-2 pr-4">{truckLabel(s.truckId)}</td>
                        <td className="py-2 pr-4">{s.fills}</td>
                        <td className="py-2 pr-4" data-testid={`km-per-litre-${s.truckId}`}>{s.kmPerLitre === null ? 'Not enough data' : s.kmPerLitre.toFixed(2)}</td>
                        <td className="py-2 pr-4">{s.costPerKm === null ? 'Not enough data' : formatRupees(s.costPerKm)}</td>
                        <td className="py-2">{s.excludedSegments}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </section>

      <section aria-labelledby="add-fuel-heading" className={CARD}>
        <h2 id="add-fuel-heading" className="text-base font-bold text-slate-900">Add a fill</h2>
        {trucks.length === 0 ? (
          <p className="text-sm text-slate-700">Add a truck in Fleet before recording fuel.</p>
        ) : (
          <form onSubmit={onSubmit} noValidate className="grid grid-cols-1 gap-3 sm:grid-cols-2" aria-describedby="fuel-form-help">
            <p id="fuel-form-help" className="sm:col-span-2 text-xs text-slate-600">Fields marked with an asterisk are required. Enter amounts in rupees.</p>
            <div>
              <label htmlFor="fuel-truckId" className="block text-sm font-medium text-slate-800">Truck *</label>
              <select id="fuel-truckId" className={INPUT} value={form.truckId} onChange={(e) => setField('truckId', e.target.value)} aria-invalid={!!errors.truckId} aria-describedby={errors.truckId ? 'fuel-truckId-error' : undefined}>
                <option value="">Choose a truck</option>
                {trucks.map((t) => (
                  <option key={t.id} value={t.id}>{truckLabel(t.id)}</option>
                ))}
              </select>
              <FieldError id="fuel-truckId-error" message={errors.truckId} />
            </div>
            <div>
              <label htmlFor="fuel-filledOn" className="block text-sm font-medium text-slate-800">Date *</label>
              <input id="fuel-filledOn" type="date" max={today} className={INPUT} value={form.filledOn} onChange={(e) => setField('filledOn', e.target.value)} aria-invalid={!!errors.filledOn} aria-describedby={errors.filledOn ? 'fuel-filledOn-error' : undefined} />
              <FieldError id="fuel-filledOn-error" message={errors.filledOn} />
            </div>
            <div>
              <label htmlFor="fuel-litres" className="block text-sm font-medium text-slate-800">Litres *</label>
              <input id="fuel-litres" inputMode="decimal" className={INPUT} value={form.litres} onChange={(e) => setField('litres', e.target.value)} aria-invalid={!!errors.litres} aria-describedby={errors.litres ? 'fuel-litres-error' : undefined} />
              <FieldError id="fuel-litres-error" message={errors.litres} />
            </div>
            <div>
              <label htmlFor="fuel-pricePerLitre" className="block text-sm font-medium text-slate-800">Price per litre (₹) *</label>
              <input id="fuel-pricePerLitre" inputMode="decimal" className={INPUT} value={form.pricePerLitre} onChange={(e) => setField('pricePerLitre', e.target.value)} aria-invalid={!!errors.pricePerLitre} aria-describedby={errors.pricePerLitre ? 'fuel-pricePerLitre-error' : undefined} />
              <FieldError id="fuel-pricePerLitre-error" message={errors.pricePerLitre} />
            </div>
            <div>
              <label htmlFor="fuel-totalAmount" className="block text-sm font-medium text-slate-800">Total paid (₹) *</label>
              <p id="fuel-totalAmount-hint" className="text-xs text-slate-500">Filled from litres × price. Change it if the bill differs.</p>
              <input id="fuel-totalAmount" inputMode="decimal" className={INPUT} value={form.totalAmount} onChange={(e) => setField('totalAmount', e.target.value)} aria-invalid={!!errors.totalAmount} aria-describedby={errors.totalAmount ? 'fuel-totalAmount-hint fuel-totalAmount-error' : 'fuel-totalAmount-hint'} />
              <FieldError id="fuel-totalAmount-error" message={errors.totalAmount} />
            </div>
            <div>
              <label htmlFor="fuel-odometerKm" className="block text-sm font-medium text-slate-800">Odometer (km) *</label>
              <input id="fuel-odometerKm" inputMode="numeric" className={INPUT} value={form.odometerKm} onChange={(e) => setField('odometerKm', e.target.value)} aria-invalid={!!errors.odometerKm} aria-describedby={errors.odometerKm ? 'fuel-odometerKm-error' : undefined} />
              <FieldError id="fuel-odometerKm-error" message={errors.odometerKm} />
            </div>
            <div>
              <label htmlFor="fuel-station" className="block text-sm font-medium text-slate-800">Station</label>
              <input id="fuel-station" className={INPUT} value={form.station} onChange={(e) => setField('station', e.target.value)} aria-invalid={!!errors.station} aria-describedby={errors.station ? 'fuel-station-error' : undefined} />
              <FieldError id="fuel-station-error" message={errors.station} />
            </div>
            <div>
              <label htmlFor="fuel-paymentMode" className="block text-sm font-medium text-slate-800">Payment</label>
              <select id="fuel-paymentMode" className={INPUT} value={form.paymentMode} onChange={(e) => setField('paymentMode', e.target.value)} aria-invalid={!!errors.paymentMode} aria-describedby={errors.paymentMode ? 'fuel-paymentMode-error' : undefined}>
                <option value="">Not recorded</option>
                {PAYMENT_MODES.map((m) => (
                  <option key={m} value={m}>{PAYMENT_LABEL[m]}</option>
                ))}
              </select>
              <FieldError id="fuel-paymentMode-error" message={errors.paymentMode} />
            </div>
            <div>
              <label htmlFor="fuel-receiptRef" className="block text-sm font-medium text-slate-800">Receipt reference</label>
              <input id="fuel-receiptRef" className={INPUT} value={form.receiptRef} onChange={(e) => setField('receiptRef', e.target.value)} aria-invalid={!!errors.receiptRef} aria-describedby={errors.receiptRef ? 'fuel-receiptRef-error' : undefined} />
              <FieldError id="fuel-receiptRef-error" message={errors.receiptRef} />
            </div>
            <div className="sm:col-span-2 space-y-2">
              {refusalMessage && (
                <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{refusalMessage}</p>
              )}
              <button type="submit" disabled={submitting} className={PRIMARY_BUTTON} aria-busy={submitting}>
                {submitting ? 'Saving…' : 'Save fill'}
              </button>
            </div>
          </form>
        )}
      </section>

      <section aria-labelledby="fuel-history-heading" className={CARD}>
        <h2 id="fuel-history-heading" className="text-base font-bold text-slate-900">Recent fills</h2>
        {recent.length === 0 ? (
          <p data-testid="fuel-empty" className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
            No fuel logs yet. Add the first fill above.
          </p>
        ) : (
          <>
            {/* #133: phones get one card per fill; the table shows from md up. */}
            <ul aria-label="Recent fills" data-testid="fuel-fill-cards" className="space-y-2 md:hidden">
              {recent.map((l) => (
                <li key={l.id} className="rounded-xl border border-slate-200 p-3 text-sm">
                  <div className="flex items-baseline justify-between gap-3">
                    <p className="min-w-0 truncate font-semibold text-slate-900">{truckLabel(l.truck_id)}</p>
                    <p className="shrink-0 font-semibold text-slate-900">{formatRupees(l.total_amount)}</p>
                  </div>
                  <p className="mt-1 text-slate-600">
                    {l.filled_on} · {l.litres.toFixed(2)} L · {l.odometer_km.toLocaleString('en-IN')} km
                  </p>
                  {l.station && <p className="mt-0.5 truncate text-slate-500">{l.station}</p>}
                </li>
              ))}
            </ul>
            <div className="hidden md:block">
              <div role="region" tabIndex={0} aria-label="Recent fills table" className="w-full max-w-full overflow-x-auto">
                <table className="min-w-full whitespace-nowrap text-left text-sm">
                  <caption className="sr-only">Fuel fills, most recent first</caption>
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-600">
                      <th scope="col" className="py-2 pr-4 font-semibold">Date</th>
                      <th scope="col" className="py-2 pr-4 font-semibold">Truck</th>
                      <th scope="col" className="py-2 pr-4 text-right font-semibold">Odometer</th>
                      <th scope="col" className="py-2 pr-4 text-right font-semibold">Litres</th>
                      <th scope="col" className="py-2 pr-4 text-right font-semibold">Total</th>
                      <th scope="col" className="py-2 font-semibold">Station</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recent.map((l) => (
                      <tr key={l.id} className="border-b border-slate-100">
                        <td className="py-2 pr-4">{l.filled_on}</td>
                        <td className="py-2 pr-4">{truckLabel(l.truck_id)}</td>
                        <td className="py-2 pr-4 text-right">{l.odometer_km.toLocaleString('en-IN')} km</td>
                        <td className="py-2 pr-4 text-right">{l.litres.toFixed(2)}</td>
                        <td className="py-2 pr-4 text-right">{formatRupees(l.total_amount)}</td>
                        <td className="py-2">{l.station ?? '-'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  )
}
